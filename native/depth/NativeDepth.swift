import Foundation
import Metal

public enum NativeDepthError: Error, CustomStringConvertible {
    case metalUnavailable
    case invalidConfig(String)
    case invalidSafetensors(String)
    case invalidInput(String)
    case inferenceFailed(String)

    public var description: String {
        switch self {
        case .metalUnavailable: return "Metal device or command queue unavailable"
        case .invalidConfig(let m): return "Invalid config: \(m)"
        case .invalidSafetensors(let m): return "Invalid safetensors: \(m)"
        case .invalidInput(let m): return "Invalid input: \(m)"
        case .inferenceFailed(let m): return "Inference failed: \(m)"
        }
    }
}

private struct TensorSlice {
    let buffer: MTLBuffer
    let offset: Int
    let shape: [Int]
}

private struct LayerBuffers {
    let n1w, n1b: TensorSlice
    let qkvW, qkvB: TensorSlice // Fused [1152, 384] and [1152] for 1x GEMM per layer
    let ow, ob, ls1: TensorSlice
    let n2w, n2b: TensorSlice
    let fc1w, fc1b, fc2w, fc2b, ls2: TensorSlice
}

private struct FusionBuffers {
    let r1c1w, r1c1b, r1c2w, r1c2b: TensorSlice
    let r2c1w, r2c1b, r2c2w, r2c2b: TensorSlice
    let projw, projb: TensorSlice
}

// Uniform structs matching Metal shader definitions (exact byte layout)
private struct GemmArgs {
    var M: UInt32; var N: UInt32; var K: UInt32
    var strideA: UInt32; var strideB: UInt32; var strideC: UInt32
}
private struct PatchExtractArgs { var H: UInt32; var W: UInt32; var ph: UInt32; var pw: UInt32 }
private struct ClsPosArgs { var numPatches: UInt32; var C: UInt32 }
private struct LnArgs { var rows: UInt32; var C: UInt32; var rowOffset: UInt32; var eps: Float }
private struct QkvSplitArgs { var N: UInt32; var Npad: UInt32; var H: UInt32; var D: UInt32 }
private struct SoftmaxArgs { var rows: UInt32; var N: UInt32; var Npad: UInt32; var scale: Float }
private struct BiasLsAddArgs { var rows: UInt32; var C: UInt32 }
private struct BiasGeluArgs { var rows: UInt32; var C: UInt32 }
private struct PixelShuffleArgs { var ph: UInt32; var pw: UInt32; var C: UInt32; var S: UInt32 }
private struct Im2ColArgs {
    var inH: UInt32; var inW: UInt32; var outH: UInt32; var outW: UInt32
    var Cin: UInt32; var stride: UInt32; var pad: UInt32
    var yStart: UInt32; var stripH: UInt32; var preReLU: UInt32
}
private struct EpilogueArgs {
    var count: UInt32; var C: UInt32
    var hasBias: UInt32; var hasSkip: UInt32; var postReLU: UInt32
}
private struct ResizeArgs {
    var inH: UInt32; var inW: UInt32; var outH: UInt32; var outW: UInt32; var C: UInt32
}
private struct HeadConv3Args { var pixels: UInt32; var C: UInt32 }
private struct Conv3DirectArgs {
    var H: UInt32; var W: UInt32; var Cin: UInt32; var Cout: UInt32
    var preReLU: UInt32; var hasSkip: UInt32; var postReLU: UInt32
}

/// Pure Swift + Direct Metal (zero MPS / zero MPSGraph) inference core for local Depth Anything V2 Small.
/// - Safe bounds-checked zero-copy mmap safetensors loading directly into Apple Silicon unified memory
/// - 100% shape-agnostic simdgroup_float8x8 Metal shaders compiled ONCE at init -> 0 ms per-shape recompilation
/// - Full IEEE FP32 precision matching offline_depth.py (exact bicubic pos-embed + align_corners=True bilinear upsampling)
public final class NativeDepth {
    private static let hiddenSize = 384
    private static let numHeads = 6
    private static let headDim = 64
    private static let patchSize = 14
    private static let baseGrid = 37
    private static let numLayers = 12
    private static let mlpDim = 1536
    private static let lnEps: Float = 1e-6
    private static let fusionCh = 64
    private static let headCh = 32
    private static let neckChannels = [48, 96, 192, 384]
    private static let reassembleFactors: [Double] = [4.0, 2.0, 1.0, 0.5]
    private static let outLayerIndices: [Int] = [2, 5, 8, 11]

    // Shape-agnostic FP32 Metal compute library compiled once (~70 ms, overlapped with mmap/QKV prep)
    private static let metalSource = """
    #include <metal_stdlib>
    using namespace metal;

    struct GemmArgs { uint M; uint N; uint K; uint strideA; uint strideB; uint strideC; };
    struct PatchExtractArgs { uint H; uint W; uint ph; uint pw; };
    struct ClsPosArgs { uint numPatches; uint C; };
    struct LnArgs { uint rows; uint C; uint rowOffset; float eps; };
    struct QkvSplitArgs { uint N; uint Npad; uint H; uint D; };
    struct SoftmaxArgs { uint rows; uint N; uint Npad; float scale; };
    struct BiasLsAddArgs { uint rows; uint C; };
    struct BiasGeluArgs { uint rows; uint C; };
    struct PixelShuffleArgs { uint ph; uint pw; uint C; uint S; };
    struct Im2ColArgs {
        uint inH; uint inW; uint outH; uint outW;
        uint Cin; uint stride; uint pad;
        uint yStart; uint stripH; uint preReLU;
    };
    struct EpilogueArgs { uint count; uint C; uint hasBias; uint hasSkip; uint postReLU; };
    struct ResizeArgs { uint inH; uint inW; uint outH; uint outW; uint C; };
    struct HeadConv3Args { uint pixels; uint C; };
    struct Conv3DirectArgs { uint H; uint W; uint Cin; uint Cout; uint preReLU; uint hasSkip; uint postReLU; };

    inline float erf_approx(float x) {
        float s = (x < 0.0f) ? -1.0f : 1.0f;
        float ax = fabs(x);
        float t = 1.0f / (1.0f + 0.3275911f * ax);
        float poly = (((((1.061405429f * t - 1.453152027f) * t) + 1.421413741f) * t - 0.284496736f) * t + 0.254829592f) * t;
        return s * (1.0f - poly * exp(-ax * ax));
    }

    // High-throughput shape-agnostic FP32 GEMM: C[b, M, N] = A[b, M, K] * B[b, N, K]^T
    // 32x64 output tile per TG, 4 simdgroups (128 threads, 2x2 of 16x32 = 8 accumulators/sg), BK=32, zero register spill.
    kernel void gemm_nt_32x64_f32(
        device const float* A [[buffer(0)]],
        device const float* B [[buffer(1)]],
        device float* C [[buffer(2)]],
        constant GemmArgs& p [[buffer(3)]],
        uint3 tgid [[threadgroup_position_in_grid]],
        uint sg_id [[simdgroup_index_in_threadgroup]],
        uint tid [[thread_index_in_threadgroup]]
    ) {
        constexpr uint BM = 32, BN = 64, BK = 32, ST = 36;
        threadgroup float smem[96 * ST]; // As[32*36] + Bs[64*36] = 3456 floats (reused as Cs[32*64] on edge tiles)
        threadgroup float* As = smem;
        threadgroup float* Bs = smem + BM * ST;

        uint b = tgid.z;
        device const float* Ab = A + b * p.strideA;
        device const float* Bb = B + b * p.strideB;
        device float* Cb = C + b * p.strideC;

        uint row0 = tgid.y * BM;
        uint col0 = tgid.x * BN;
        uint sgr = (sg_id >> 1) * 16;
        uint sgc = (sg_id & 1) * 32;

        simdgroup_float8x8 c0[4], c1[4];
        for (uint j = 0; j < 4; ++j) {
            c0[j] = make_filled_simdgroup_matrix<float, 8, 8>(0.0f);
            c1[j] = make_filled_simdgroup_matrix<float, 8, 8>(0.0f);
        }

        uint r0 = tid >> 3;          // 0..15 (8 float4s per row)
        uint c0_off = (tid & 7) << 2; // 0, 4, ..., 28
        bool fullA = (row0 + BM <= p.M);
        bool fullB = (col0 + BN <= p.N);
        bool kAligned4 = ((p.K & 3u) == 0u);

        for (uint k0 = 0; k0 < p.K; k0 += BK) {
            if (kAligned4 && (k0 + BK <= p.K)) {
                #pragma unroll
                for (uint t = 0; t < 2; ++t) {
                    uint r = r0 + t * 16;
                    uint ga = row0 + r;
                    *(threadgroup float4*)(As + r * ST + c0_off) = (fullA || ga < p.M)
                        ? *(device const float4*)(Ab + ga * p.K + k0 + c0_off) : float4(0.0f);
                }
                #pragma unroll
                for (uint t = 0; t < 4; ++t) {
                    uint r = r0 + t * 16;
                    uint gb = col0 + r;
                    *(threadgroup float4*)(Bs + r * ST + c0_off) = (fullB || gb < p.N)
                        ? *(device const float4*)(Bb + gb * p.K + k0 + c0_off) : float4(0.0f);
                }
            } else {
                for (uint t = 0; t < 2; ++t) {
                    uint r = r0 + t * 16;
                    uint ga = row0 + r;
                    for (uint d = 0; d < 4; ++d) {
                        uint cc = c0_off + d;
                        uint gk = k0 + cc;
                        As[r * ST + cc] = (ga < p.M && gk < p.K) ? Ab[ga * p.K + gk] : 0.0f;
                    }
                }
                for (uint t = 0; t < 4; ++t) {
                    uint r = r0 + t * 16;
                    uint gb = col0 + r;
                    for (uint d = 0; d < 4; ++d) {
                        uint cc = c0_off + d;
                        uint gk = k0 + cc;
                        Bs[r * ST + cc] = (gb < p.N && gk < p.K) ? Bb[gb * p.K + gk] : 0.0f;
                    }
                }
            }
            threadgroup_barrier(mem_flags::mem_threadgroup);

            #pragma unroll
            for (uint kk = 0; kk < BK; kk += 8) {
                simdgroup_float8x8 a0, a1, bv[4];
                simdgroup_load(a0, As + (sgr + 0) * ST + kk, ST);
                simdgroup_load(a1, As + (sgr + 8) * ST + kk, ST);
                for (uint j = 0; j < 4; ++j)
                    simdgroup_load(bv[j], Bs + (sgc + j * 8) * ST + kk, ST, 0, true);
                for (uint j = 0; j < 4; ++j) {
                    simdgroup_multiply_accumulate(c0[j], a0, bv[j], c0[j]);
                    simdgroup_multiply_accumulate(c1[j], a1, bv[j], c1[j]);
                }
            }
            threadgroup_barrier(mem_flags::mem_threadgroup);
        }

        if (fullA && fullB) {
            for (uint j = 0; j < 4; ++j) {
                simdgroup_store(c0[j], Cb + (row0 + sgr + 0) * p.N + (col0 + sgc + j * 8), p.N);
                simdgroup_store(c1[j], Cb + (row0 + sgr + 8) * p.N + (col0 + sgc + j * 8), p.N);
            }
        } else {
            threadgroup float* Cs = smem;
            for (uint j = 0; j < 4; ++j) {
                simdgroup_store(c0[j], Cs + (sgr + 0) * BN + (sgc + j * 8), BN);
                simdgroup_store(c1[j], Cs + (sgr + 8) * BN + (sgc + j * 8), BN);
            }
            threadgroup_barrier(mem_flags::mem_threadgroup);
            for (uint i = tid; i < BM * BN; i += 128) {
                uint r = i / BN;
                uint c = i - r * BN;
                if (row0 + r < p.M && col0 + c < p.N) {
                    Cb[(row0 + r) * p.N + (col0 + c)] = Cs[i];
                }
            }
        }
    }

    // High-throughput shape-agnostic FP32 GEMM: C[b, M, N] = A[b, M, K] * B[b, K, N]
    kernel void gemm_nn_32x64_f32(
        device const float* A [[buffer(0)]],
        device const float* B [[buffer(1)]],
        device float* C [[buffer(2)]],
        constant GemmArgs& p [[buffer(3)]],
        uint3 tgid [[threadgroup_position_in_grid]],
        uint sg_id [[simdgroup_index_in_threadgroup]],
        uint tid [[thread_index_in_threadgroup]]
    ) {
        constexpr uint BM = 32, BN = 64, BK = 32, STA = 36, STB = 68;
        threadgroup float smem[BM * STA + BK * STB]; // 3328 floats (reused as Cs[32*64] on edge tiles)
        threadgroup float* As = smem;
        threadgroup float* Bs = smem + BM * STA;

        uint b = tgid.z;
        device const float* Ab = A + b * p.strideA;
        device const float* Bb = B + b * p.strideB;
        device float* Cb = C + b * p.strideC;

        uint row0 = tgid.y * BM;
        uint col0 = tgid.x * BN;
        uint sgr = (sg_id >> 1) * 16;
        uint sgc = (sg_id & 1) * 32;

        simdgroup_float8x8 c0[4], c1[4];
        for (uint j = 0; j < 4; ++j) {
            c0[j] = make_filled_simdgroup_matrix<float, 8, 8>(0.0f);
            c1[j] = make_filled_simdgroup_matrix<float, 8, 8>(0.0f);
        }

        uint rA = tid >> 3;          // 0..15
        uint cA = (tid & 7) << 2;    // 0, 4, ..., 28
        uint rB = tid >> 4;          // 0..7
        uint cB = (tid & 15) << 2;   // 0, 4, ..., 60
        bool fullA = (row0 + BM <= p.M);
        bool fullB = (col0 + BN <= p.N);
        bool kAligned4 = ((p.K & 3u) == 0u);
        bool nAligned4 = ((p.N & 3u) == 0u);

        for (uint k0 = 0; k0 < p.K; k0 += BK) {
            // Load As [32, 32]
            if (kAligned4 && (k0 + BK <= p.K)) {
                #pragma unroll
                for (uint t = 0; t < 2; ++t) {
                    uint r = rA + t * 16;
                    uint ga = row0 + r;
                    *(threadgroup float4*)(As + r * STA + cA) = (fullA || ga < p.M)
                        ? *(device const float4*)(Ab + ga * p.K + k0 + cA) : float4(0.0f);
                }
            } else {
                for (uint t = 0; t < 2; ++t) {
                    uint r = rA + t * 16;
                    uint ga = row0 + r;
                    for (uint d = 0; d < 4; ++d) {
                        uint cc = cA + d;
                        uint gk = k0 + cc;
                        As[r * STA + cc] = (ga < p.M && gk < p.K) ? Ab[ga * p.K + gk] : 0.0f;
                    }
                }
            }

            // Load Bs [32, 64]
            if (nAligned4 && fullB) {
                #pragma unroll
                for (uint t = 0; t < 4; ++t) {
                    uint r = rB + t * 8;
                    uint gk = k0 + r;
                    *(threadgroup float4*)(Bs + r * STB + cB) = (gk < p.K)
                        ? *(device const float4*)(Bb + gk * p.N + col0 + cB) : float4(0.0f);
                }
            } else {
                for (uint t = 0; t < 4; ++t) {
                    uint r = rB + t * 8;
                    uint gk = k0 + r;
                    for (uint d = 0; d < 4; ++d) {
                        uint cc = cB + d;
                        uint gc = col0 + cc;
                        Bs[r * STB + cc] = (gk < p.K && gc < p.N) ? Bb[gk * p.N + gc] : 0.0f;
                    }
                }
            }
            threadgroup_barrier(mem_flags::mem_threadgroup);

            #pragma unroll
            for (uint kk = 0; kk < BK; kk += 8) {
                simdgroup_float8x8 a0, a1, bv[4];
                simdgroup_load(a0, As + (sgr + 0) * STA + kk, STA);
                simdgroup_load(a1, As + (sgr + 8) * STA + kk, STA);
                for (uint j = 0; j < 4; ++j)
                    simdgroup_load(bv[j], Bs + kk * STB + (sgc + j * 8), STB, 0, false);
                for (uint j = 0; j < 4; ++j) {
                    simdgroup_multiply_accumulate(c0[j], a0, bv[j], c0[j]);
                    simdgroup_multiply_accumulate(c1[j], a1, bv[j], c1[j]);
                }
            }
            threadgroup_barrier(mem_flags::mem_threadgroup);
        }

        if (fullA && fullB) {
            for (uint j = 0; j < 4; ++j) {
                simdgroup_store(c0[j], Cb + (row0 + sgr + 0) * p.N + (col0 + sgc + j * 8), p.N);
                simdgroup_store(c1[j], Cb + (row0 + sgr + 8) * p.N + (col0 + sgc + j * 8), p.N);
            }
        } else {
            threadgroup float* Cs = smem;
            for (uint j = 0; j < 4; ++j) {
                simdgroup_store(c0[j], Cs + (sgr + 0) * BN + (sgc + j * 8), BN);
                simdgroup_store(c1[j], Cs + (sgr + 8) * BN + (sgc + j * 8), BN);
            }
            threadgroup_barrier(mem_flags::mem_threadgroup);
            for (uint i = tid; i < BM * BN; i += 128) {
                uint r = i / BN;
                uint c = i - r * BN;
                if (row0 + r < p.M && col0 + c < p.N) {
                    Cb[(row0 + r) * p.N + (col0 + c)] = Cs[i];
                }
            }
        }
    }

    // CHW [3, H, W] -> [ph*pw, 588] matching (3, 14, 14) patch weight layout
    kernel void patch_extract_f32(
        device const float* inp [[buffer(0)]],
        device float* out [[buffer(1)]],
        constant PatchExtractArgs& p [[buffer(2)]],
        uint gid [[thread_position_in_grid]]
    ) {
        uint total = p.ph * p.pw * 588u;
        if (gid >= total) return;
        uint patchIdx = gid / 588u;
        uint k = gid - patchIdx * 588u;
        uint py = patchIdx / p.pw;
        uint px = patchIdx - py * p.pw;
        uint c = k / 196u;
        uint rem = k - c * 196u;
        uint ky = rem / 14u;
        uint kx = rem - ky * 14u;
        uint iy = py * 14u + ky;
        uint ix = px * 14u + kx;
        out[gid] = inp[(c * p.H + iy) * p.W + ix];
    }

    // Prepend CLS token, add patch bias (for rows >= 1), add positional embeddings -> [1+numPatches, C]
    kernel void cls_pos_add_f32(
        device const float* patchOut [[buffer(0)]],
        device const float* patchB [[buffer(1)]],
        device const float* clsTok [[buffer(2)]],
        device const float* posEmb [[buffer(3)]],
        device float* out [[buffer(4)]],
        constant ClsPosArgs& p [[buffer(5)]],
        uint gid [[thread_position_in_grid]]
    ) {
        uint total = (p.numPatches + 1u) * p.C;
        if (gid >= total) return;
        uint row = gid / p.C;
        uint c = gid - row * p.C;
        float v = (row == 0u) ? clsTok[c] : (patchOut[(row - 1u) * p.C + c] + patchB[c]);
        out[gid] = v + posEmb[gid];
    }

    // Exact FP32 register-cached two-pass LayerNorm for C=384 (128 threads, 3 floats/thread = 1 VRAM read, 1 write)
    kernel void layernorm_f32(
        device const float* x [[buffer(0)]],
        device const float* w [[buffer(1)]],
        device const float* b [[buffer(2)]],
        device float* y [[buffer(3)]],
        constant LnArgs& p [[buffer(4)]],
        uint row [[threadgroup_position_in_grid]],
        uint tid [[thread_index_in_threadgroup]],
        uint tgSize [[threads_per_threadgroup]]
    ) {
        if (row >= p.rows) return;
        device const float* xr = x + (row + p.rowOffset) * p.C;
        device float* yr = y + row * p.C;

        threadgroup float sm[8];
        threadgroup float bcast;
        uint sg = tid >> 5, lane = tid & 31;

        if (p.C == 384u && tgSize == 128u) {
            float v0 = xr[tid];
            float v1 = xr[tid + 128u];
            float v2 = xr[tid + 256u];
            float sum = simd_sum(v0 + v1 + v2);
            if (lane == 0u) sm[sg] = sum;
            threadgroup_barrier(mem_flags::mem_threadgroup);
            if (sg == 0u) {
                float s = simd_sum((lane < 4u) ? sm[lane] : 0.0f);
                if (lane == 0u) bcast = s * (1.0f / 384.0f);
            }
            threadgroup_barrier(mem_flags::mem_threadgroup);
            float mean = bcast;

            float d0 = v0 - mean, d1 = v1 - mean, d2 = v2 - mean;
            float vsum = simd_sum(d0 * d0 + d1 * d1 + d2 * d2);
            threadgroup_barrier(mem_flags::mem_threadgroup);
            if (lane == 0u) sm[sg] = vsum;
            threadgroup_barrier(mem_flags::mem_threadgroup);
            if (sg == 0u) {
                float vs = simd_sum((lane < 4u) ? sm[lane] : 0.0f);
                if (lane == 0u) bcast = rsqrt(vs * (1.0f / 384.0f) + p.eps);
            }
            threadgroup_barrier(mem_flags::mem_threadgroup);
            float invStd = bcast;

            yr[tid]        = d0 * invStd * w[tid]        + b[tid];
            yr[tid + 128u] = d1 * invStd * w[tid + 128u] + b[tid + 128u];
            yr[tid + 256u] = d2 * invStd * w[tid + 256u] + b[tid + 256u];
            return;
        }

        float sum = 0.0f;
        for (uint i = tid; i < p.C; i += tgSize) sum += xr[i];
        sum = simd_sum(sum);
        if (lane == 0u) sm[sg] = sum;
        threadgroup_barrier(mem_flags::mem_threadgroup);
        if (sg == 0u) {
            float v = (lane < (tgSize >> 5)) ? sm[lane] : 0.0f;
            float tot = simd_sum(v);
            if (lane == 0u) bcast = tot / float(p.C);
        }
        threadgroup_barrier(mem_flags::mem_threadgroup);
        float mean = bcast;

        float vsum = 0.0f;
        for (uint i = tid; i < p.C; i += tgSize) {
            float d = xr[i] - mean;
            vsum += d * d;
        }
        vsum = simd_sum(vsum);
        threadgroup_barrier(mem_flags::mem_threadgroup);
        if (lane == 0u) sm[sg] = vsum;
        threadgroup_barrier(mem_flags::mem_threadgroup);
        if (sg == 0u) {
            float v = (lane < (tgSize >> 5)) ? sm[lane] : 0.0f;
            float tot = simd_sum(v);
            if (lane == 0u) bcast = rsqrt(tot / float(p.C) + p.eps);
        }
        threadgroup_barrier(mem_flags::mem_threadgroup);
        float invStd = bcast;

        for (uint i = tid; i < p.C; i += tgSize) {
            yr[i] = (xr[i] - mean) * invStd * w[i] + b[i];
        }
    }

    // Add QKV bias and split [N, 3*H*D] -> zero-padded Q,K,V [H, Npad, D]
    kernel void qkv_bias_split_f32(
        device const float* qkv [[buffer(0)]],
        device const float* bias [[buffer(1)]],
        device float* Q [[buffer(2)]],
        device float* K [[buffer(3)]],
        device float* V [[buffer(4)]],
        constant QkvSplitArgs& p [[buffer(5)]],
        uint gid [[thread_position_in_grid]]
    ) {
        uint C = p.H * p.D;
        uint total = p.Npad * C;
        if (gid >= total) return;
        uint t = gid / C;
        uint c = gid - t * C;
        uint h = c / p.D;
        uint d = c - h * p.D;
        uint dstIdx = (h * p.Npad + t) * p.D + d;
        if (t < p.N) {
            uint srcBase = t * (3u * C);
            Q[dstIdx] = qkv[srcBase + c] + bias[c];
            K[dstIdx] = qkv[srcBase + C + c] + bias[C + c];
            V[dstIdx] = qkv[srcBase + 2u * C + c] + bias[2u * C + c];
        } else {
            Q[dstIdx] = 0.0f;
            K[dstIdx] = 0.0f;
            V[dstIdx] = 0.0f;
        }
    }

    // In-place register-cached scaled softmax over [H, Npad, Npad] (1 VRAM read + 1 VRAM write for N <= 4096!)
    kernel void softmax_rows_f32(
        device float* S [[buffer(0)]],
        constant SoftmaxArgs& p [[buffer(1)]],
        uint row [[threadgroup_position_in_grid]],
        uint tid [[thread_index_in_threadgroup]],
        uint tgSize [[threads_per_threadgroup]]
    ) {
        if (row >= p.rows) return;
        uint h = row / p.Npad;
        uint q = row - h * p.Npad;
        device float* x = S + row * p.Npad;
        if (q >= p.N) {
            for (uint i = tid; i < p.Npad; i += tgSize) x[i] = 0.0f;
            return;
        }

        threadgroup float sm[8];
        threadgroup float bcast;
        uint sg = tid >> 5, lane = tid & 31;

        if (p.N <= 4096u && tgSize == 256u) {
            float vals[16];
            uint cnt = 0u;
            float mx = -INFINITY;
            for (uint i = tid; i < p.N; i += 256u) {
                float v = x[i] * p.scale;
                vals[cnt++] = v;
                mx = max(mx, v);
            }
            mx = simd_max(mx);
            if (lane == 0u) sm[sg] = mx;
            threadgroup_barrier(mem_flags::mem_threadgroup);
            if (sg == 0u) {
                float m = simd_max((lane < 8u) ? sm[lane] : -INFINITY);
                if (lane == 0u) bcast = m;
            }
            threadgroup_barrier(mem_flags::mem_threadgroup);
            float rowMax = bcast;

            float sum = 0.0f;
            for (uint k = 0u; k < cnt; ++k) {
                float e = exp(vals[k] - rowMax);
                vals[k] = e;
                sum += e;
            }
            sum = simd_sum(sum);
            threadgroup_barrier(mem_flags::mem_threadgroup);
            if (lane == 0u) sm[sg] = sum;
            threadgroup_barrier(mem_flags::mem_threadgroup);
            if (sg == 0u) {
                float s = simd_sum((lane < 8u) ? sm[lane] : 0.0f);
                if (lane == 0u) bcast = 1.0f / s;
            }
            threadgroup_barrier(mem_flags::mem_threadgroup);
            float invSum = bcast;

            uint idx = tid;
            for (uint k = 0u; k < cnt; ++k, idx += 256u) {
                x[idx] = vals[k] * invSum;
            }
            for (uint i = p.N + tid; i < p.Npad; i += 256u) {
                x[i] = 0.0f;
            }
            return;
        }

        // General fallback for very large N > 4096
        float mx = -INFINITY;
        for (uint i = tid; i < p.N; i += tgSize) {
            float v = x[i] * p.scale;
            x[i] = v;
            mx = max(mx, v);
        }
        mx = simd_max(mx);
        if (lane == 0u) sm[sg] = mx;
        threadgroup_barrier(mem_flags::mem_threadgroup);
        if (sg == 0u) {
            float m = simd_max((lane < (tgSize >> 5)) ? sm[lane] : -INFINITY);
            if (lane == 0u) bcast = m;
        }
        threadgroup_barrier(mem_flags::mem_threadgroup);
        float rowMax = bcast;

        float sum = 0.0f;
        for (uint i = tid; i < p.N; i += tgSize) {
            float e = exp(x[i] - rowMax);
            x[i] = e;
            sum += e;
        }
        sum = simd_sum(sum);
        threadgroup_barrier(mem_flags::mem_threadgroup);
        if (lane == 0u) sm[sg] = sum;
        threadgroup_barrier(mem_flags::mem_threadgroup);
        if (sg == 0u) {
            float s = simd_sum((lane < (tgSize >> 5)) ? sm[lane] : 0.0f);
            if (lane == 0u) bcast = 1.0f / s;
        }
        threadgroup_barrier(mem_flags::mem_threadgroup);
        float invSum = bcast;
        for (uint i = tid; i < p.N; i += tgSize) x[i] *= invSum;
        for (uint i = p.N + tid; i < p.Npad; i += tgSize) x[i] = 0.0f;
    }

    // Merge heads [H, Npad, D] -> [N, H*D]
    kernel void attn_merge_heads_f32(
        device const float* inp [[buffer(0)]],
        device float* out [[buffer(1)]],
        constant QkvSplitArgs& p [[buffer(2)]],
        uint gid [[thread_position_in_grid]]
    ) {
        uint C = p.H * p.D;
        uint total = p.N * C;
        if (gid >= total) return;
        uint t = gid / C;
        uint c = gid - t * C;
        uint h = c / p.D;
        uint d = c - h * p.D;
        out[gid] = inp[(h * p.Npad + t) * p.D + d];
    }

    // Fused x += (y + bias) * ls
    kernel void bias_ls_add_f32(
        device float* x [[buffer(0)]],
        device const float* y [[buffer(1)]],
        device const float* bias [[buffer(2)]],
        device const float* ls [[buffer(3)]],
        constant BiasLsAddArgs& p [[buffer(4)]],
        uint gid [[thread_position_in_grid]]
    ) {
        uint total = p.rows * p.C;
        if (gid >= total) return;
        uint c = gid % p.C;
        x[gid] += (y[gid] + bias[c]) * ls[c];
    }

    // In-place exact GELU(y + bias)
    kernel void bias_gelu_f32(
        device float* y [[buffer(0)]],
        device const float* bias [[buffer(1)]],
        constant BiasGeluArgs& p [[buffer(2)]],
        uint gid [[thread_position_in_grid]]
    ) {
        uint total = p.rows * p.C;
        if (gid >= total) return;
        uint c = gid % p.C;
        float v = y[gid] + bias[c];
        y[gid] = 0.5f * v * (1.0f + erf_approx(v * 0.7071067811865475f));
    }

    // Non-overlapping conv_transpose scatter: [ph*pw, C*S*S] -> NHWC [ph*S, pw*S, C] + bias
    kernel void pixel_shuffle_bias_nhwc_f32(
        device const float* inp [[buffer(0)]],
        device const float* bias [[buffer(1)]],
        device float* out [[buffer(2)]],
        constant PixelShuffleArgs& p [[buffer(3)]],
        uint gid [[thread_position_in_grid]]
    ) {
        uint outH = p.ph * p.S;
        uint outW = p.pw * p.S;
        uint total = outH * outW * p.C;
        if (gid >= total) return;
        uint pix = gid / p.C;
        uint co = gid - pix * p.C;
        uint oy = pix / outW;
        uint ox = pix - oy * outW;
        uint py = oy / p.S;
        uint ky = oy - py * p.S;
        uint px = ox / p.S;
        uint kx = ox - px * p.S;
        uint SS = p.S * p.S;
        uint srcIdx = (py * p.pw + px) * (p.C * SS) + (co * SS + ky * p.S + kx);
        out[gid] = inp[srcIdx] + bias[co];
    }

    // NHWC [inH, inW, Cin] -> col [stripH * outW, Cin * 9] in (ci, ky, kx) order (9 taps/thread -> 9x fewer divs!)
    kernel void im2col_3x3_f32(
        device const float* inp [[buffer(0)]],
        device float* col [[buffer(1)]],
        constant Im2ColArgs& p [[buffer(2)]],
        uint gid [[thread_position_in_grid]]
    ) {
        uint total = p.stripH * p.outW * p.Cin;
        if (gid >= total) return;
        uint row = gid / p.Cin;
        uint ci = gid - row * p.Cin;
        uint oy = p.yStart + row / p.outW;
        uint ox = row % p.outW;
        int iy0 = int(oy * p.stride) - int(p.pad);
        int ix0 = int(ox * p.stride) - int(p.pad);
        device float* dst = col + gid * 9u;
        bool pre = (p.preReLU != 0u);
        #pragma unroll
        for (int ky = 0; ky < 3; ++ky) {
            int iy = iy0 + ky;
            bool yOk = (iy >= 0 && iy < int(p.inH));
            uint rowBase = yOk ? (uint(iy) * p.inW) : 0u;
            #pragma unroll
            for (int kx = 0; kx < 3; ++kx) {
                int ix = ix0 + kx;
                float v = 0.0f;
                if (yOk && ix >= 0 && ix < int(p.inW)) {
                    v = inp[(rowBase + uint(ix)) * p.Cin + ci];
                    if (pre && v < 0.0f) v = 0.0f;
                }
                dst[uint(ky * 3 + kx)] = v;
            }
        }
    }

    // Fused NHWC epilogue: out = postReLU(y + bias + skip)
    kernel void epilogue_nhwc_f32(
        device const float* y [[buffer(0)]],
        device const float* bias [[buffer(1)]],
        device const float* skip [[buffer(2)]],
        device float* out [[buffer(3)]],
        constant EpilogueArgs& p [[buffer(4)]],
        uint gid [[thread_position_in_grid]]
    ) {
        if (gid >= p.count) return;
        float v = y[gid];
        if (p.hasBias != 0u) v += bias[gid % p.C];
        if (p.hasSkip != 0u) v += skip[gid];
        if (p.postReLU != 0u && v < 0.0f) v = 0.0f;
        out[gid] = v;
    }

    // Exact PyTorch bilinear resize align_corners=True on NHWC tensors
    kernel void bilinear_resize_ac_nhwc_f32(
        device const float* inp [[buffer(0)]],
        device float* out [[buffer(1)]],
        constant ResizeArgs& p [[buffer(2)]],
        uint gid [[thread_position_in_grid]]
    ) {
        uint total = p.outH * p.outW * p.C;
        if (gid >= total) return;
        uint pix = gid / p.C;
        uint c = gid - pix * p.C;
        uint oy = pix / p.outW;
        uint ox = pix - oy * p.outW;

        float sy = (p.outH > 1u) ? float(p.inH - 1u) / float(p.outH - 1u) : 0.0f;
        float sx = (p.outW > 1u) ? float(p.inW - 1u) / float(p.outW - 1u) : 0.0f;
        float fy = float(oy) * sy;
        float fx = float(ox) * sx;
        uint y0 = min(uint(fy), p.inH - 1u);
        uint y1 = min(y0 + 1u, p.inH - 1u);
        uint x0 = min(uint(fx), p.inW - 1u);
        uint x1 = min(x0 + 1u, p.inW - 1u);
        float wy = fy - float(y0);
        float wx = fx - float(x0);

        float v00 = inp[(y0 * p.inW + x0) * p.C + c];
        float v01 = inp[(y0 * p.inW + x1) * p.C + c];
        float v10 = inp[(y1 * p.inW + x0) * p.C + c];
        float v11 = inp[(y1 * p.inW + x1) * p.C + c];
        float top = fma(wx, v01 - v00, v00);
        float bot = fma(wx, v11 - v10, v10);
        out[gid] = fma(wy, bot - top, top);
    }

    // Final 1x1 conv (32 -> 1) + bias + ReLU directly into flat HW output
    kernel void head_conv3_relu_f32(
        device const float* inp [[buffer(0)]],
        device const float* w [[buffer(1)]],
        device const float* bias [[buffer(2)]],
        device float* out [[buffer(3)]],
        constant HeadConv3Args& p [[buffer(4)]],
        uint gid [[thread_position_in_grid]]
    ) {
        if (gid >= p.pixels) return;
        device const float* x = inp + gid * p.C;
        float acc = bias[0];
        for (uint c = 0u; c < p.C; ++c) acc = fma(x[c], w[c], acc);
        out[gid] = (acc > 0.0f) ? acc : 0.0f;
    }

    // Direct zero-im2col simdgroup 3x3 s1 p1 conv for NHWC tensors with Cin, Cout multiples of 32 (fuses preReLU + bias + skip + postReLU)
    // Weights layout: wTap[9, Cout, Cin]. TG = 128 threads (4 simdgroups), tile = 4 rows x 16 cols x 32 Cout.
    kernel void conv3x3_direct_nhwc_f32(
        device const float* inp [[buffer(0)]],
        device const float* wTap [[buffer(1)]],
        device const float* bias [[buffer(2)]],
        device const float* skip [[buffer(3)]],
        device float* out [[buffer(4)]],
        constant Conv3DirectArgs& p [[buffer(5)]],
        uint3 tgid [[threadgroup_position_in_grid]],
        uint sg_id [[simdgroup_index_in_threadgroup]],
        uint tid [[thread_index_in_threadgroup]]
    ) {
        constexpr uint ST = 36;
        threadgroup float tile[6 * 18 * ST]; // 108 x 36 = 3888 floats (15.5 KB), reused as Cs[64 * 32] in epilogue
        threadgroup float Bs[32 * ST];       // 32 x 36 = 1152 floats (4.6 KB)

        uint y0 = tgid.y * 4u;
        uint x0 = tgid.x * 16u;
        uint co0 = tgid.z * 32u;

        simdgroup_float8x8 c0[4], c1[4];
        for (uint j = 0; j < 4; ++j) {
            c0[j] = make_filled_simdgroup_matrix<float, 8, 8>(0.0f);
            c1[j] = make_filled_simdgroup_matrix<float, 8, 8>(0.0f);
        }

        bool pre = (p.preReLU != 0u);
        uint rB0 = tid >> 3;           // 0..15 (8 float4s per row)
        uint cB0 = (tid & 7u) << 2;    // 0, 4, ..., 28

        for (uint ci0 = 0u; ci0 < p.Cin; ci0 += 32u) {
            // Load 6x18 input patch x 32 channels (864 float4s across 128 threads)
            for (uint idx = tid; idx < 864u; idx += 128u) {
                uint pix = idx >> 3;
                uint c4 = (idx & 7u) << 2;
                uint dy = pix / 18u;
                uint dx = pix - dy * 18u;
                int iy = int(y0) - 1 + int(dy);
                int ix = int(x0) - 1 + int(dx);
                float4 v = float4(0.0f);
                if (iy >= 0 && iy < int(p.H) && ix >= 0 && ix < int(p.W)) {
                    v = *(device const float4*)(inp + (uint(iy) * p.W + uint(ix)) * p.Cin + ci0 + c4);
                    if (pre) v = max(v, float4(0.0f));
                }
                *(threadgroup float4*)(tile + pix * ST + c4) = v;
            }
            threadgroup_barrier(mem_flags::mem_threadgroup);

            for (uint tap = 0u; tap < 9u; ++tap) {
                uint ky = tap / 3u;
                uint kx = tap - ky * 3u;
                device const float* wBase = wTap + (tap * p.Cout + co0) * p.Cin + ci0;
                // Load 32x32 weights (256 float4s -> 2 float4s/thread)
                *(threadgroup float4*)(Bs + rB0 * ST + cB0) = *(device const float4*)(wBase + rB0 * p.Cin + cB0);
                *(threadgroup float4*)(Bs + (rB0 + 16u) * ST + cB0) = *(device const float4*)(wBase + (rB0 + 16u) * p.Cin + cB0);
                threadgroup_barrier(mem_flags::mem_threadgroup);

                uint baseRow = (sg_id + ky) * 18u + kx;
                #pragma unroll
                for (uint kk = 0u; kk < 32u; kk += 8u) {
                    simdgroup_float8x8 a0, a1, bv[4];
                    simdgroup_load(a0, tile + (baseRow + 0u) * ST + kk, ST);
                    simdgroup_load(a1, tile + (baseRow + 8u) * ST + kk, ST);
                    for (uint j = 0; j < 4; ++j)
                        simdgroup_load(bv[j], Bs + (j * 8u) * ST + kk, ST, 0, true);
                    for (uint j = 0; j < 4; ++j) {
                        simdgroup_multiply_accumulate(c0[j], a0, bv[j], c0[j]);
                        simdgroup_multiply_accumulate(c1[j], a1, bv[j], c1[j]);
                    }
                }
                threadgroup_barrier(mem_flags::mem_threadgroup);
            }
        }

        // Epilogue through Cs (reusing tile): bias + optional skip + optional postReLU
        threadgroup float* Cs = tile;
        for (uint j = 0; j < 4; ++j) {
            simdgroup_store(c0[j], Cs + (sg_id * 16u + 0u) * 32u + j * 8u, 32u);
            simdgroup_store(c1[j], Cs + (sg_id * 16u + 8u) * 32u + j * 8u, 32u);
        }
        threadgroup_barrier(mem_flags::mem_threadgroup);

        bool doSkip = (p.hasSkip != 0u);
        bool doRelu = (p.postReLU != 0u);
        for (uint idx = tid; idx < 2048u; idx += 128u) {
            uint pix = idx >> 5;
            uint c = idx & 31u;
            uint oy = y0 + (pix >> 4);
            uint ox = x0 + (pix & 15u);
            if (oy < p.H && ox < p.W) {
                uint dstOff = (oy * p.W + ox) * p.Cout + co0 + c;
                float v = Cs[idx] + bias[co0 + c];
                if (doSkip) v += skip[dstOff];
                if (doRelu && v < 0.0f) v = 0.0f;
                out[dstOff] = v;
            }
        }
    }
    """

    private let device: MTLDevice
    private let queue: MTLCommandQueue
    private let weightsBuffer: MTLBuffer
    private let fusedQkvBuffer: MTLBuffer
    private let tapWeightsBuffer: MTLBuffer

    // Compiled Metal compute pipelines (compiled ONCE, reused for ALL shapes!)
    private let psoGemmNT: MTLComputePipelineState
    private let psoGemmNN: MTLComputePipelineState
    private let psoConv3Direct: MTLComputePipelineState
    private let psoPatchExtract: MTLComputePipelineState
    private let psoClsPosAdd: MTLComputePipelineState
    private let psoLayerNorm: MTLComputePipelineState
    private let psoQkvSplit: MTLComputePipelineState
    private let psoSoftmax: MTLComputePipelineState
    private let psoAttnMerge: MTLComputePipelineState
    private let psoBiasLsAdd: MTLComputePipelineState
    private let psoBiasGelu: MTLComputePipelineState
    private let psoPixelShuffle: MTLComputePipelineState
    private let psoIm2Col: MTLComputePipelineState
    private let psoEpilogue: MTLComputePipelineState
    private let psoResize: MTLComputePipelineState
    private let psoHeadConv3: MTLComputePipelineState

    // Zero-copy weight slices
    private let clsTokenW, patchW, patchB, basePosW: TensorSlice
    private let clsPosFloats: [Float]
    private let patchPosFloats: [Float]
    private let layers: [LayerBuffers]
    private let finalLnW, finalLnB: TensorSlice
    private let projW, projB, neckConvs: [TensorSlice]
    private let resize4W, resize4B, resize2W, resize2B, resizeHalfW, resizeHalfB: TensorSlice
    private let fusionLayers: [FusionBuffers]
    private let headC1W, headC1B, headC2W, headC2B, headC3W, headC3B: TensorSlice

    // Thread-safe reusable buffers & caches
    private let lock = NSLock()
    private var posCache: [Int: TensorSlice] = [:]
    private var scratchSharedIn: MTLBuffer?
    private var scratchSharedOut: MTLBuffer?
    private var scratchPriv: [String: MTLBuffer] = [:]
    private var dummyBuf: MTLBuffer

    public init(modelRoot: URL) throws {
        guard let dev = MTLCreateSystemDefaultDevice(), let q = dev.makeCommandQueue() else {
            throw NativeDepthError.metalUnavailable
        }
        self.device = dev
        self.queue = q

        // Compile the shape-agnostic Metal shader library asynchronously while config/mmap/QKV prep runs on main thread!
        var compiledLib: MTLLibrary?
        var compileErr: Error?
        let libGroup = DispatchGroup()
        libGroup.enter()
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                compiledLib = try dev.makeLibrary(source: Self.metalSource, options: nil)
            } catch {
                compileErr = error
            }
            libGroup.leave()
        }

        // 1. Validate config.json strictly
        try Self.validateConfig(at: modelRoot.appendingPathComponent("config.json"))

        // 2. Safely mmap model.safetensors & validate bounds/shapes/dtypes
        let (buf, basePtr, metas) = try Self.loadAndValidateSafetensors(
            at: modelRoot.appendingPathComponent("model.safetensors"),
            device: dev
        )
        self.weightsBuffer = buf

        let C = Self.hiddenSize
        let G = Self.baseGrid

        func slice(_ key: String) throws -> TensorSlice {
            guard let m = metas[key] else {
                throw NativeDepthError.invalidSafetensors("Missing tensor \(key)")
            }
            return TensorSlice(buffer: buf, offset: m.byteOffset, shape: m.shape)
        }

        // 3. Copy base pos embeddings to CPU array for bicubic resize
        let posSlice = try slice("backbone.embeddings.position_embeddings")
        self.basePosW = posSlice
        let posPtr = basePtr.advanced(by: posSlice.offset).assumingMemoryBound(to: Float.self)
        self.clsPosFloats = Array(UnsafeBufferPointer(start: posPtr, count: C))
        self.patchPosFloats = Array(UnsafeBufferPointer(start: posPtr.advanced(by: C), count: G * G * C))

        self.clsTokenW = try slice("backbone.embeddings.cls_token")
        self.patchW = try slice("backbone.embeddings.patch_embeddings.projection.weight")
        self.patchB = try slice("backbone.embeddings.patch_embeddings.projection.bias")

        // 4. Fuse Q, K, V weights & biases into contiguous [1152, 384] + [1152] per layer (~1.5 ms memcpy -> saves 24 GEMMs!)
        let qkvWBytes = 3 * C * C * 4
        let qkvBBytes = 3 * C * 4
        let perLayerQkvBytes = qkvWBytes + qkvBBytes
        guard let qkvBuf = dev.makeBuffer(length: Self.numLayers * perLayerQkvBytes, options: .storageModeShared) else {
            throw NativeDepthError.inferenceFailed("Failed to allocate fused QKV buffer")
        }
        self.fusedQkvBuffer = qkvBuf
        let qkvBase = qkvBuf.contents()

        var layerArr: [LayerBuffers] = []
        layerArr.reserveCapacity(Self.numLayers)
        for i in 0..<Self.numLayers {
            let p = "backbone.encoder.layer.\(i)."
            let qwM = metas[p + "attention.attention.query.weight"]!
            let kwM = metas[p + "attention.attention.key.weight"]!
            let vwM = metas[p + "attention.attention.value.weight"]!
            let qbM = metas[p + "attention.attention.query.bias"]!
            let kbM = metas[p + "attention.attention.key.bias"]!
            let vbM = metas[p + "attention.attention.value.bias"]!

            let dstWOff = i * perLayerQkvBytes
            let dstBOff = dstWOff + qkvWBytes
            let singleW = C * C * 4
            let singleB = C * 4
            memcpy(qkvBase.advanced(by: dstWOff), basePtr.advanced(by: qwM.byteOffset), singleW)
            memcpy(qkvBase.advanced(by: dstWOff + singleW), basePtr.advanced(by: kwM.byteOffset), singleW)
            memcpy(qkvBase.advanced(by: dstWOff + 2 * singleW), basePtr.advanced(by: vwM.byteOffset), singleW)
            memcpy(qkvBase.advanced(by: dstBOff), basePtr.advanced(by: qbM.byteOffset), singleB)
            memcpy(qkvBase.advanced(by: dstBOff + singleB), basePtr.advanced(by: kbM.byteOffset), singleB)
            memcpy(qkvBase.advanced(by: dstBOff + 2 * singleB), basePtr.advanced(by: vbM.byteOffset), singleB)

            layerArr.append(LayerBuffers(
                n1w: try slice(p + "norm1.weight"),
                n1b: try slice(p + "norm1.bias"),
                qkvW: TensorSlice(buffer: qkvBuf, offset: dstWOff, shape: [3 * C, C]),
                qkvB: TensorSlice(buffer: qkvBuf, offset: dstBOff, shape: [3 * C]),
                ow: try slice(p + "attention.output.dense.weight"),
                ob: try slice(p + "attention.output.dense.bias"),
                ls1: try slice(p + "layer_scale1.lambda1"),
                n2w: try slice(p + "norm2.weight"),
                n2b: try slice(p + "norm2.bias"),
                fc1w: try slice(p + "mlp.fc1.weight"),
                fc1b: try slice(p + "mlp.fc1.bias"),
                fc2w: try slice(p + "mlp.fc2.weight"),
                fc2b: try slice(p + "mlp.fc2.bias"),
                ls2: try slice(p + "layer_scale2.lambda1")
            ))
        }
        self.layers = layerArr
        self.finalLnW = try slice("backbone.layernorm.weight")
        self.finalLnB = try slice("backbone.layernorm.bias")

        var pWs: [TensorSlice] = [], pBs: [TensorSlice] = [], nCs: [TensorSlice] = []
        for j in 0..<4 {
            let rp = "neck.reassemble_stage.layers.\(j)."
            pWs.append(try slice(rp + "projection.weight"))
            pBs.append(try slice(rp + "projection.bias"))
            nCs.append(try slice("neck.convs.\(j).weight"))
        }
        self.projW = pWs
        self.projB = pBs
        self.neckConvs = nCs
        self.resize4W = try slice("neck.reassemble_stage.layers.0.resize.weight")
        self.resize4B = try slice("neck.reassemble_stage.layers.0.resize.bias")
        self.resize2W = try slice("neck.reassemble_stage.layers.1.resize.weight")
        self.resize2B = try slice("neck.reassemble_stage.layers.1.resize.bias")
        self.resizeHalfW = try slice("neck.reassemble_stage.layers.3.resize.weight")
        self.resizeHalfB = try slice("neck.reassemble_stage.layers.3.resize.bias")

        // 5. Pack fusion (64->64) + head (64->32, 32->32) 3x3 weights into [9, Cout, Cin] tap layout (~2.5 MB, ~0.3 ms)
        // for zero-im2col direct simdgroup conv3x3!
        let fConvBytes = 64 * 64 * 9 * 4
        let h1Bytes = 32 * 64 * 9 * 4
        let h2Bytes = 32 * 32 * 9 * 4
        let totalTapBytes = 16 * fConvBytes + h1Bytes + h2Bytes
        guard let tapBuf = dev.makeBuffer(length: totalTapBytes, options: .storageModeShared) else {
            throw NativeDepthError.inferenceFailed("Failed to allocate tap weights buffer")
        }
        self.tapWeightsBuffer = tapBuf
        let tapBase = tapBuf.contents().assumingMemoryBound(to: Float.self)
        var tapOffFloats = 0

        func packOihwToTap(_ key: String, cout: Int, cin: Int) throws -> TensorSlice {
            guard let m = metas[key] else { throw NativeDepthError.invalidSafetensors("Missing \(key)") }
            let src = basePtr.advanced(by: m.byteOffset).assumingMemoryBound(to: Float.self)
            let dst = tapBase.advanced(by: tapOffFloats)
            let byteOff = tapOffFloats * 4
            for co in 0..<cout {
                for ci in 0..<cin {
                    let sBase = (co * cin + ci) * 9
                    for t in 0..<9 {
                        dst[(t * cout + co) * cin + ci] = src[sBase + t]
                    }
                }
            }
            tapOffFloats += 9 * cout * cin
            return TensorSlice(buffer: tapBuf, offset: byteOff, shape: [9, cout, cin])
        }

        var fArr: [FusionBuffers] = []
        for idx in 0..<4 {
            let fp = "neck.fusion_stage.layers.\(idx)."
            fArr.append(FusionBuffers(
                r1c1w: try packOihwToTap(fp + "residual_layer1.convolution1.weight", cout: 64, cin: 64),
                r1c1b: try slice(fp + "residual_layer1.convolution1.bias"),
                r1c2w: try packOihwToTap(fp + "residual_layer1.convolution2.weight", cout: 64, cin: 64),
                r1c2b: try slice(fp + "residual_layer1.convolution2.bias"),
                r2c1w: try packOihwToTap(fp + "residual_layer2.convolution1.weight", cout: 64, cin: 64),
                r2c1b: try slice(fp + "residual_layer2.convolution1.bias"),
                r2c2w: try packOihwToTap(fp + "residual_layer2.convolution2.weight", cout: 64, cin: 64),
                r2c2b: try slice(fp + "residual_layer2.convolution2.bias"),
                projw: try slice(fp + "projection.weight"),
                projb: try slice(fp + "projection.bias")
            ))
        }
        self.fusionLayers = fArr
        self.headC1W = try packOihwToTap("head.conv1.weight", cout: 32, cin: 64)
        self.headC1B = try slice("head.conv1.bias")
        self.headC2W = try packOihwToTap("head.conv2.weight", cout: 32, cin: 32)
        self.headC2B = try slice("head.conv2.bias")
        self.headC3W = try slice("head.conv3.weight")
        self.headC3B = try slice("head.conv3.bias")

        guard let db = dev.makeBuffer(length: 256, options: .storageModePrivate) else {
            throw NativeDepthError.inferenceFailed("Failed to allocate dummy buffer")
        }
        self.dummyBuf = db

        // Wait for async Metal library compile and build all 15 shape-agnostic PSOs in parallel
        libGroup.wait()
        if let err = compileErr {
            throw NativeDepthError.inferenceFailed("Metal shader compilation failed: \(err)")
        }
        guard let lib = compiledLib else {
            throw NativeDepthError.inferenceFailed("Metal library nil")
        }

        let fnNames = [
            "gemm_nt_32x64_f32", "gemm_nn_32x64_f32", "conv3x3_direct_nhwc_f32",
            "patch_extract_f32", "cls_pos_add_f32", "layernorm_f32",
            "qkv_bias_split_f32", "softmax_rows_f32", "attn_merge_heads_f32",
            "bias_ls_add_f32", "bias_gelu_f32", "pixel_shuffle_bias_nhwc_f32",
            "im2col_3x3_f32", "epilogue_nhwc_f32", "bilinear_resize_ac_nhwc_f32", "head_conv3_relu_f32"
        ]
        var psos = [MTLComputePipelineState?](repeating: nil, count: fnNames.count)
        var psoErr: Error?
        let psoLock = NSLock()
        DispatchQueue.concurrentPerform(iterations: fnNames.count) { idx in
            do {
                guard let fn = lib.makeFunction(name: fnNames[idx]) else {
                    throw NativeDepthError.inferenceFailed("Missing Metal function \(fnNames[idx])")
                }
                let pso = try dev.makeComputePipelineState(function: fn)
                psoLock.lock(); psos[idx] = pso; psoLock.unlock()
            } catch {
                psoLock.lock(); if psoErr == nil { psoErr = error }; psoLock.unlock()
            }
        }
        if let err = psoErr { throw err }

        self.psoGemmNT = psos[0]!
        self.psoGemmNN = psos[1]!
        self.psoConv3Direct = psos[2]!
        self.psoPatchExtract = psos[3]!
        self.psoClsPosAdd = psos[4]!
        self.psoLayerNorm = psos[5]!
        self.psoQkvSplit = psos[6]!
        self.psoSoftmax = psos[7]!
        self.psoAttnMerge = psos[8]!
        self.psoBiasLsAdd = psos[9]!
        self.psoBiasGelu = psos[10]!
        self.psoPixelShuffle = psos[11]!
        self.psoIm2Col = psos[12]!
        self.psoEpilogue = psos[13]!
        self.psoResize = psos[14]!
        self.psoHeadConv3 = psos[15]!

        self.posCache[(G << 16) | G] = posSlice
    }

    private func ensurePriv(_ key: String, bytes: Int) throws -> MTLBuffer {
        let need = max(256, bytes)
        if let b = scratchPriv[key], b.length >= need { return b }
        guard let nb = device.makeBuffer(length: need, options: .storageModePrivate) else {
            throw NativeDepthError.inferenceFailed("Failed to allocate private buffer \(key) (\(need) B)")
        }
        scratchPriv[key] = nb
        return nb
    }

    private func ensureShared(_ cur: inout MTLBuffer?, bytes: Int) throws -> MTLBuffer {
        let need = max(256, bytes)
        if let b = cur, b.length >= need { return b }
        guard let nb = device.makeBuffer(length: need, options: .storageModeShared) else {
            throw NativeDepthError.inferenceFailed("Failed to allocate shared buffer (\(need) B)")
        }
        cur = nb
        return nb
    }

    /// Run Depth Anything V2 Small inference on a normalized CHW Float32 tensor (`3 * height * width`).
    /// Supports any width/height multiples of 14 up to 1400 with zero per-resolution pipeline recompilation.
    public func predict(input: [Float], width: Int, height: Int,
                        patches: ((UnsafeRawBufferPointer) -> Void)? = nil) throws -> [Float] {
        guard width >= Self.patchSize, height >= Self.patchSize,
              width % Self.patchSize == 0, height % Self.patchSize == 0,
              width <= 1400, height <= 1400 else {
            throw NativeDepthError.invalidInput("width (\(width)) and height (\(height)) must be positive multiples of 14 (<= 1400)")
        }
        let expectedCount = 3 * height * width
        guard input.count == expectedCount else {
            throw NativeDepthError.invalidInput("input length \(input.count) != 3 * \(height) * \(width) (\(expectedCount))")
        }

        let ph = height / Self.patchSize
        let pw = width / Self.patchSize
        let numPatches = ph * pw
        let N = 1 + numPatches
        let Npad = (N + 31) & ~31
        let C = Self.hiddenSize
        let Hnum = Self.numHeads
        let Hdim = Self.headDim
        let Mdim = Self.mlpDim
        let Fch = Self.fusionCh
        let Hch = Self.headCh

        lock.lock()
        defer { lock.unlock() }

        let posSlice = try getPosEmbed(ph: ph, pw: pw)

        let inBytes = expectedCount * 4
        let inBuf = try ensureShared(&scratchSharedIn, bytes: inBytes)
        _ = input.withUnsafeBytes { raw in
            memcpy(inBuf.contents(), raw.baseAddress!, inBytes)
        }
        let outCount = height * width
        let outBuf = try ensureShared(&scratchSharedOut, bytes: outCount * 4)

        // Allocate/reuse GPU-private intermediate scratch buffers
        let patchColBuf = try ensurePriv("patchCol", bytes: numPatches * 588 * 4)
        let patchOutBuf = try ensurePriv("patchOut", bytes: numPatches * C * 4)
        let xBuf = try ensurePriv("x", bytes: N * C * 4)
        let normBuf = try ensurePriv("norm", bytes: N * C * 4)
        let qkvOutBuf = try ensurePriv("qkvOut", bytes: N * 3 * C * 4)
        let qBuf = try ensurePriv("q", bytes: Hnum * Npad * Hdim * 4)
        let kBuf = try ensurePriv("k", bytes: Hnum * Npad * Hdim * 4)
        let vBuf = try ensurePriv("v", bytes: Hnum * Npad * Hdim * 4)
        let scoresBuf = try ensurePriv("scores", bytes: Hnum * Npad * Npad * 4)
        let attnHeadBuf = try ensurePriv("attnHead", bytes: Hnum * Npad * Hdim * 4)
        let projTmpBuf = try ensurePriv("projTmp", bytes: N * C * 4)
        let mlpBuf = try ensurePriv("mlp", bytes: N * Mdim * 4)

        let stageBufs = [
            try ensurePriv("stage0", bytes: numPatches * C * 4),
            try ensurePriv("stage1", bytes: numPatches * C * 4),
            try ensurePriv("stage2", bytes: numPatches * C * 4),
            try ensurePriv("stage3", bytes: numPatches * C * 4),
        ]

        let h4 = 4 * ph, w4 = 4 * pw
        let h2 = 2 * ph, w2 = 2 * pw
        let hHalf = (ph + 1) / 2, wHalf = (pw + 1) / 2
        let h8 = 8 * ph, w8 = 8 * pw

        let feat0Buf = try ensurePriv("feat0", bytes: h4 * w4 * Fch * 4)
        let feat1Buf = try ensurePriv("feat1", bytes: h2 * w2 * Fch * 4)
        let feat2Buf = try ensurePriv("feat2", bytes: ph * pw * Fch * 4)
        let feat3Buf = try ensurePriv("feat3", bytes: hHalf * wHalf * Fch * 4)
        let reasTmpA = try ensurePriv("reasTmpA", bytes: max(numPatches * 384, h4 * w4 * 48) * 4)
        let reasTmpB = try ensurePriv("reasTmpB", bytes: max(numPatches * 48 * 16, h2 * w2 * 96) * 4)

        let fusMaxElems = max(h8 * w8 * Fch, height * width * Hch)
        let fusA = try ensurePriv("fusA", bytes: fusMaxElems * 4)
        let fusB = try ensurePriv("fusB", bytes: fusMaxElems * 4)
        let fusC = try ensurePriv("fusC", bytes: max(h4 * w4 * Fch, height * width * Hch) * 4)
        let fusD = try ensurePriv("fusD", bytes: max(h4 * w4 * Fch, height * width * Hch) * 4)

        let im2ColBudgetFloats = 6 * 1024 * 1024 // 24 MB bounded strip scratch
        let im2ColBuf = try ensurePriv("im2col", bytes: im2ColBudgetFloats * 4)

        guard let cb = queue.makeCommandBuffer(), let enc = cb.makeComputeCommandEncoder() else {
            throw NativeDepthError.inferenceFailed("Failed to create MTLCommandBuffer / MTLComputeCommandEncoder")
        }

        // All ops share ONE single MTLComputeCommandEncoder -> zero encoder-switch overhead!
        func dispatch1D(_ pso: MTLComputePipelineState, count: Int, bind: () -> Void) {
            guard count > 0 else { return }
            enc.setComputePipelineState(pso)
            bind()
            let tg = min(256, pso.maxTotalThreadsPerThreadgroup)
            let groups = (count + tg - 1) / tg
            enc.dispatchThreadgroups(MTLSize(width: groups, height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: tg, height: 1, depth: 1))
        }

        func gemmNT(
            A: MTLBuffer, offA: Int = 0,
            B: MTLBuffer, offB: Int = 0,
            Cbuf: MTLBuffer, offC: Int = 0,
            M: Int, Ncol: Int, K: Int,
            batch: Int = 1, strideA: Int = 0, strideB: Int = 0, strideC: Int = 0
        ) {
            var args = GemmArgs(
                M: UInt32(M), N: UInt32(Ncol), K: UInt32(K),
                strideA: UInt32(strideA), strideB: UInt32(strideB), strideC: UInt32(strideC)
            )
            enc.setComputePipelineState(psoGemmNT)
            enc.setBuffer(A, offset: offA, index: 0)
            enc.setBuffer(B, offset: offB, index: 1)
            enc.setBuffer(Cbuf, offset: offC, index: 2)
            enc.setBytes(&args, length: MemoryLayout<GemmArgs>.size, index: 3)
            enc.dispatchThreadgroups(
                MTLSize(width: (Ncol + 63) / 64, height: (M + 31) / 32, depth: batch),
                threadsPerThreadgroup: MTLSize(width: 128, height: 1, depth: 1)
            )
        }

        func gemmNN(
            A: MTLBuffer, offA: Int = 0,
            B: MTLBuffer, offB: Int = 0,
            Cbuf: MTLBuffer, offC: Int = 0,
            M: Int, Ncol: Int, K: Int,
            batch: Int = 1, strideA: Int = 0, strideB: Int = 0, strideC: Int = 0
        ) {
            var args = GemmArgs(
                M: UInt32(M), N: UInt32(Ncol), K: UInt32(K),
                strideA: UInt32(strideA), strideB: UInt32(strideB), strideC: UInt32(strideC)
            )
            enc.setComputePipelineState(psoGemmNN)
            enc.setBuffer(A, offset: offA, index: 0)
            enc.setBuffer(B, offset: offB, index: 1)
            enc.setBuffer(Cbuf, offset: offC, index: 2)
            enc.setBytes(&args, length: MemoryLayout<GemmArgs>.size, index: 3)
            enc.dispatchThreadgroups(
                MTLSize(width: (Ncol + 63) / 64, height: (M + 31) / 32, depth: batch),
                threadsPerThreadgroup: MTLSize(width: 128, height: 1, depth: 1)
            )
        }

        func encodeLayerNorm(src: MTLBuffer, w: TensorSlice, b: TensorSlice, dst: MTLBuffer, rows: Int, rowOffset: Int = 0) {
            var args = LnArgs(rows: UInt32(rows), C: UInt32(C), rowOffset: UInt32(rowOffset), eps: Self.lnEps)
            enc.setComputePipelineState(psoLayerNorm)
            enc.setBuffer(src, offset: 0, index: 0)
            enc.setBuffer(w.buffer, offset: w.offset, index: 1)
            enc.setBuffer(b.buffer, offset: b.offset, index: 2)
            enc.setBuffer(dst, offset: 0, index: 3)
            enc.setBytes(&args, length: MemoryLayout<LnArgs>.size, index: 4)
            enc.dispatchThreadgroups(MTLSize(width: rows, height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: 128, height: 1, depth: 1))
        }

        func encodeEpilogue(y: MTLBuffer, offY: Int = 0, bias: TensorSlice?, skip: MTLBuffer?, offSkip: Int = 0, dst: MTLBuffer, offDst: Int = 0, count: Int, Cch: Int, postReLU: Bool) {
            var args = EpilogueArgs(
                count: UInt32(count), C: UInt32(Cch),
                hasBias: bias != nil ? 1 : 0,
                hasSkip: skip != nil ? 1 : 0,
                postReLU: postReLU ? 1 : 0
            )
            dispatch1D(psoEpilogue, count: count) {
                enc.setBuffer(y, offset: offY, index: 0)
                enc.setBuffer(bias?.buffer ?? dummyBuf, offset: bias?.offset ?? 0, index: 1)
                enc.setBuffer(skip ?? dummyBuf, offset: offSkip, index: 2)
                enc.setBuffer(dst, offset: offDst, index: 3)
                enc.setBytes(&args, length: MemoryLayout<EpilogueArgs>.size, index: 4)
            }
        }

        func encodeConv3x3(
            src: MTLBuffer, inH: Int, inW: Int, Cin: Int,
            w: TensorSlice, bias: TensorSlice?, Cout: Int,
            stride: Int, pad: Int, preReLU: Bool,
            skip: MTLBuffer?, postReLU: Bool,
            dst: MTLBuffer
        ) {
            let outH = (inH + 2 * pad - 3) / stride + 1
            let outW = (inW + 2 * pad - 3) / stride + 1
            let K = Cin * 9
            let maxStripH = max(1, im2ColBudgetFloats / max(1, outW * K))
            var y0 = 0
            while y0 < outH {
                let sh = min(maxStripH, outH - y0)
                let rows = sh * outW
                var iArgs = Im2ColArgs(
                    inH: UInt32(inH), inW: UInt32(inW), outH: UInt32(outH), outW: UInt32(outW),
                    Cin: UInt32(Cin), stride: UInt32(stride), pad: UInt32(pad),
                    yStart: UInt32(y0), stripH: UInt32(sh), preReLU: preReLU ? 1 : 0
                )
                dispatch1D(psoIm2Col, count: rows * Cin) {
                    enc.setBuffer(src, offset: 0, index: 0)
                    enc.setBuffer(im2ColBuf, offset: 0, index: 1)
                    enc.setBytes(&iArgs, length: MemoryLayout<Im2ColArgs>.size, index: 2)
                }
                let byteOff = y0 * outW * Cout * 4
                gemmNT(A: im2ColBuf, B: w.buffer, offB: w.offset, Cbuf: dst, offC: byteOff, M: rows, Ncol: Cout, K: K)
                if bias != nil || skip != nil || postReLU {
                    encodeEpilogue(
                        y: dst, offY: byteOff, bias: bias, skip: skip, offSkip: byteOff,
                        dst: dst, offDst: byteOff, count: rows * Cout, Cch: Cout, postReLU: postReLU
                    )
                }
                y0 += sh
            }
        }

        func encodeConv1x1(src: MTLBuffer, pixels: Int, Cin: Int, w: TensorSlice, bias: TensorSlice?, Cout: Int, dst: MTLBuffer) {
            gemmNT(A: src, B: w.buffer, offB: w.offset, Cbuf: dst, M: pixels, Ncol: Cout, K: Cin)
            if let b = bias {
                encodeEpilogue(y: dst, bias: b, skip: nil, dst: dst, count: pixels * Cout, Cch: Cout, postReLU: false)
            }
        }

        func encodeResize(src: MTLBuffer, inH: Int, inW: Int, dst: MTLBuffer, outH: Int, outW: Int, Cch: Int) {
            var args = ResizeArgs(inH: UInt32(inH), inW: UInt32(inW), outH: UInt32(outH), outW: UInt32(outW), C: UInt32(Cch))
            dispatch1D(psoResize, count: outH * outW * Cch) {
                enc.setBuffer(src, offset: 0, index: 0)
                enc.setBuffer(dst, offset: 0, index: 1)
                enc.setBytes(&args, length: MemoryLayout<ResizeArgs>.size, index: 2)
            }
        }

        // ==================== 1. PATCH EMBEDDING ====================
        var peArgs = PatchExtractArgs(H: UInt32(height), W: UInt32(width), ph: UInt32(ph), pw: UInt32(pw))
        dispatch1D(psoPatchExtract, count: numPatches * 588) {
            enc.setBuffer(inBuf, offset: 0, index: 0)
            enc.setBuffer(patchColBuf, offset: 0, index: 1)
            enc.setBytes(&peArgs, length: MemoryLayout<PatchExtractArgs>.size, index: 2)
        }
        gemmNT(A: patchColBuf, B: patchW.buffer, offB: patchW.offset, Cbuf: patchOutBuf, M: numPatches, Ncol: C, K: 588)

        var cpArgs = ClsPosArgs(numPatches: UInt32(numPatches), C: UInt32(C))
        dispatch1D(psoClsPosAdd, count: N * C) {
            enc.setBuffer(patchOutBuf, offset: 0, index: 0)
            enc.setBuffer(patchB.buffer, offset: patchB.offset, index: 1)
            enc.setBuffer(clsTokenW.buffer, offset: clsTokenW.offset, index: 2)
            enc.setBuffer(posSlice.buffer, offset: posSlice.offset, index: 3)
            enc.setBuffer(xBuf, offset: 0, index: 4)
            enc.setBytes(&cpArgs, length: MemoryLayout<ClsPosArgs>.size, index: 5)
        }

        // ==================== 2. 12 DINOv2 ViT-S BLOCKS ====================
        var qkvSpArgs = QkvSplitArgs(N: UInt32(N), Npad: UInt32(Npad), H: UInt32(Hnum), D: UInt32(Hdim))
        var smArgs = SoftmaxArgs(rows: UInt32(Hnum * Npad), N: UInt32(N), Npad: UInt32(Npad), scale: Float(1.0 / sqrt(Double(Hdim))))
        var lsArgs = BiasLsAddArgs(rows: UInt32(N), C: UInt32(C))
        var geluArgs = BiasGeluArgs(rows: UInt32(N), C: UInt32(Mdim))

        var stageIdx = 0
        for i in 0..<Self.numLayers {
            let lw = layers[i]
            // Norm1 + Fused QKV
            encodeLayerNorm(src: xBuf, w: lw.n1w, b: lw.n1b, dst: normBuf, rows: N)
            gemmNT(A: normBuf, B: lw.qkvW.buffer, offB: lw.qkvW.offset, Cbuf: qkvOutBuf, M: N, Ncol: 3 * C, K: C)

            // Bias + Split [N, 1152] -> zero-padded Q,K,V [6, Npad, 64]
            dispatch1D(psoQkvSplit, count: Npad * C) {
                enc.setBuffer(qkvOutBuf, offset: 0, index: 0)
                enc.setBuffer(lw.qkvB.buffer, offset: lw.qkvB.offset, index: 1)
                enc.setBuffer(qBuf, offset: 0, index: 2)
                enc.setBuffer(kBuf, offset: 0, index: 3)
                enc.setBuffer(vBuf, offset: 0, index: 4)
                enc.setBytes(&qkvSpArgs, length: MemoryLayout<QkvSplitArgs>.size, index: 5)
            }

            // Batched Attention: Q*K^T -> register-cached Softmax -> P*V (all 32-aligned for peak float4 speed!)
            gemmNT(A: qBuf, B: kBuf, Cbuf: scoresBuf, M: Npad, Ncol: Npad, K: Hdim, batch: Hnum, strideA: Npad * Hdim, strideB: Npad * Hdim, strideC: Npad * Npad)
            enc.setComputePipelineState(psoSoftmax)
            enc.setBuffer(scoresBuf, offset: 0, index: 0)
            enc.setBytes(&smArgs, length: MemoryLayout<SoftmaxArgs>.size, index: 1)
            enc.dispatchThreadgroups(MTLSize(width: Hnum * Npad, height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: 256, height: 1, depth: 1))
            gemmNN(A: scoresBuf, B: vBuf, Cbuf: attnHeadBuf, M: Npad, Ncol: Hdim, K: Npad, batch: Hnum, strideA: Npad * Npad, strideB: Npad * Hdim, strideC: Npad * Hdim)

            // Merge heads -> normBuf [N, 384] -> OutProj -> LayerScale1 + Residual Add
            dispatch1D(psoAttnMerge, count: N * C) {
                enc.setBuffer(attnHeadBuf, offset: 0, index: 0)
                enc.setBuffer(normBuf, offset: 0, index: 1)
                enc.setBytes(&qkvSpArgs, length: MemoryLayout<QkvSplitArgs>.size, index: 2)
            }
            gemmNT(A: normBuf, B: lw.ow.buffer, offB: lw.ow.offset, Cbuf: projTmpBuf, M: N, Ncol: C, K: C)
            dispatch1D(psoBiasLsAdd, count: N * C) {
                enc.setBuffer(xBuf, offset: 0, index: 0)
                enc.setBuffer(projTmpBuf, offset: 0, index: 1)
                enc.setBuffer(lw.ob.buffer, offset: lw.ob.offset, index: 2)
                enc.setBuffer(lw.ls1.buffer, offset: lw.ls1.offset, index: 3)
                enc.setBytes(&lsArgs, length: MemoryLayout<BiasLsAddArgs>.size, index: 4)
            }

            // Norm2 -> FC1 -> GELU -> FC2 -> LayerScale2 + Residual Add
            encodeLayerNorm(src: xBuf, w: lw.n2w, b: lw.n2b, dst: normBuf, rows: N)
            gemmNT(A: normBuf, B: lw.fc1w.buffer, offB: lw.fc1w.offset, Cbuf: mlpBuf, M: N, Ncol: Mdim, K: C)
            dispatch1D(psoBiasGelu, count: N * Mdim) {
                enc.setBuffer(mlpBuf, offset: 0, index: 0)
                enc.setBuffer(lw.fc1b.buffer, offset: lw.fc1b.offset, index: 1)
                enc.setBytes(&geluArgs, length: MemoryLayout<BiasGeluArgs>.size, index: 2)
            }
            gemmNT(A: mlpBuf, B: lw.fc2w.buffer, offB: lw.fc2w.offset, Cbuf: projTmpBuf, M: N, Ncol: C, K: Mdim)
            dispatch1D(psoBiasLsAdd, count: N * C) {
                enc.setBuffer(xBuf, offset: 0, index: 0)
                enc.setBuffer(projTmpBuf, offset: 0, index: 1)
                enc.setBuffer(lw.fc2b.buffer, offset: lw.fc2b.offset, index: 2)
                enc.setBuffer(lw.ls2.buffer, offset: lw.ls2.offset, index: 3)
                enc.setBytes(&lsArgs, length: MemoryLayout<BiasLsAddArgs>.size, index: 4)
            }

            if stageIdx < 4 && i == Self.outLayerIndices[stageIdx] {
                encodeLayerNorm(src: xBuf, w: finalLnW, b: finalLnB, dst: stageBufs[stageIdx], rows: numPatches, rowOffset: 1)
                stageIdx += 1
            }
        }

        // ==================== 3. DPT REASSEMBLE + NECK 3x3 ====================
        encodeConv1x1(src: stageBufs[0], pixels: numPatches, Cin: C, w: projW[0], bias: projB[0], Cout: 48, dst: reasTmpA)
        gemmNN(A: reasTmpA, B: resize4W.buffer, offB: resize4W.offset, Cbuf: reasTmpB, M: numPatches, Ncol: 48 * 16, K: 48)
        var ps4 = PixelShuffleArgs(ph: UInt32(ph), pw: UInt32(pw), C: 48, S: 4)
        dispatch1D(psoPixelShuffle, count: h4 * w4 * 48) {
            enc.setBuffer(reasTmpB, offset: 0, index: 0)
            enc.setBuffer(resize4B.buffer, offset: resize4B.offset, index: 1)
            enc.setBuffer(reasTmpA, offset: 0, index: 2)
            enc.setBytes(&ps4, length: MemoryLayout<PixelShuffleArgs>.size, index: 3)
        }
        encodeConv3x3(src: reasTmpA, inH: h4, inW: w4, Cin: 48, w: neckConvs[0], bias: nil, Cout: Fch, stride: 1, pad: 1, preReLU: false, skip: nil, postReLU: false, dst: feat0Buf)

        encodeConv1x1(src: stageBufs[1], pixels: numPatches, Cin: C, w: projW[1], bias: projB[1], Cout: 96, dst: reasTmpA)
        gemmNN(A: reasTmpA, B: resize2W.buffer, offB: resize2W.offset, Cbuf: reasTmpB, M: numPatches, Ncol: 96 * 4, K: 96)
        var ps2 = PixelShuffleArgs(ph: UInt32(ph), pw: UInt32(pw), C: 96, S: 2)
        dispatch1D(psoPixelShuffle, count: h2 * w2 * 96) {
            enc.setBuffer(reasTmpB, offset: 0, index: 0)
            enc.setBuffer(resize2B.buffer, offset: resize2B.offset, index: 1)
            enc.setBuffer(reasTmpA, offset: 0, index: 2)
            enc.setBytes(&ps2, length: MemoryLayout<PixelShuffleArgs>.size, index: 3)
        }
        encodeConv3x3(src: reasTmpA, inH: h2, inW: w2, Cin: 96, w: neckConvs[1], bias: nil, Cout: Fch, stride: 1, pad: 1, preReLU: false, skip: nil, postReLU: false, dst: feat1Buf)

        encodeConv1x1(src: stageBufs[2], pixels: numPatches, Cin: C, w: projW[2], bias: projB[2], Cout: 192, dst: reasTmpA)
        encodeConv3x3(src: reasTmpA, inH: ph, inW: pw, Cin: 192, w: neckConvs[2], bias: nil, Cout: Fch, stride: 1, pad: 1, preReLU: false, skip: nil, postReLU: false, dst: feat2Buf)

        encodeConv1x1(src: stageBufs[3], pixels: numPatches, Cin: C, w: projW[3], bias: projB[3], Cout: 384, dst: reasTmpA)
        encodeConv3x3(src: reasTmpA, inH: ph, inW: pw, Cin: 384, w: resizeHalfW, bias: resizeHalfB, Cout: 384, stride: 2, pad: 1, preReLU: false, skip: nil, postReLU: false, dst: reasTmpB)
        encodeConv3x3(src: reasTmpB, inH: hHalf, inW: wHalf, Cin: 384, w: neckConvs[3], bias: nil, Cout: Fch, stride: 1, pad: 1, preReLU: false, skip: nil, postReLU: false, dst: feat3Buf)

        func encodeConv3x3Direct(
            src: MTLBuffer, H: Int, W: Int, Cin: Int,
            wTap: TensorSlice, bias: TensorSlice, Cout: Int,
            preReLU: Bool, skip: MTLBuffer?, postReLU: Bool,
            dst: MTLBuffer
        ) {
            var args = Conv3DirectArgs(
                H: UInt32(H), W: UInt32(W), Cin: UInt32(Cin), Cout: UInt32(Cout),
                preReLU: preReLU ? 1 : 0, hasSkip: skip != nil ? 1 : 0, postReLU: postReLU ? 1 : 0
            )
            enc.setComputePipelineState(psoConv3Direct)
            enc.setBuffer(src, offset: 0, index: 0)
            enc.setBuffer(wTap.buffer, offset: wTap.offset, index: 1)
            enc.setBuffer(bias.buffer, offset: bias.offset, index: 2)
            enc.setBuffer(skip ?? dummyBuf, offset: 0, index: 3)
            enc.setBuffer(dst, offset: 0, index: 4)
            enc.setBytes(&args, length: MemoryLayout<Conv3DirectArgs>.size, index: 5)
            enc.dispatchThreadgroups(
                MTLSize(width: (W + 15) / 16, height: (H + 3) / 4, depth: Cout / 32),
                threadsPerThreadgroup: MTLSize(width: 128, height: 1, depth: 1)
            )
        }

        // ==================== 4. DPT FUSION (coarsest -> finest, zero-im2col direct simdgroup conv3x3) ====================
        let stageInfo: [(MTLBuffer, Int, Int, Int, Int)] = [
            (feat3Buf, hHalf, wHalf, ph, pw),
            (feat2Buf, ph, pw, h2, w2),
            (feat1Buf, h2, w2, h4, w4),
            (feat0Buf, h4, w4, h8, w8),
        ]
        var curFused: MTLBuffer? = nil
        for idx in 0..<4 {
            let fw = fusionLayers[idx]
            let (featBuf, curH, curW, nextH, nextW) = stageInfo[idx]
            let fusedIn: MTLBuffer
            if let prev = curFused {
                encodeConv3x3Direct(src: featBuf, H: curH, W: curW, Cin: Fch, wTap: fw.r1c1w, bias: fw.r1c1b, Cout: Fch, preReLU: true, skip: nil, postReLU: false, dst: fusC)
                encodeConv3x3Direct(src: fusC, H: curH, W: curW, Cin: Fch, wTap: fw.r1c2w, bias: fw.r1c2b, Cout: Fch, preReLU: true, skip: featBuf, postReLU: false, dst: fusD)
                encodeEpilogue(y: prev, bias: nil, skip: fusD, dst: fusC, count: curH * curW * Fch, Cch: Fch, postReLU: false)
                fusedIn = fusC
            } else {
                fusedIn = featBuf
            }
            encodeConv3x3Direct(src: fusedIn, H: curH, W: curW, Cin: Fch, wTap: fw.r2c1w, bias: fw.r2c1b, Cout: Fch, preReLU: true, skip: nil, postReLU: false, dst: fusB)
            encodeConv3x3Direct(src: fusB, H: curH, W: curW, Cin: Fch, wTap: fw.r2c2w, bias: fw.r2c2b, Cout: Fch, preReLU: true, skip: fusedIn, postReLU: false, dst: fusD)
            encodeResize(src: fusD, inH: curH, inW: curW, dst: fusB, outH: nextH, outW: nextW, Cch: Fch)
            encodeConv1x1(src: fusB, pixels: nextH * nextW, Cin: Fch, w: fw.projw, bias: fw.projb, Cout: Fch, dst: fusA)
            curFused = fusA
        }

        // ==================== 5. DEPTH HEAD (zero-im2col direct simdgroup conv3x3) ====================
        encodeConv3x3Direct(src: curFused!, H: h8, W: w8, Cin: Fch, wTap: headC1W, bias: headC1B, Cout: Hch, preReLU: false, skip: nil, postReLU: false, dst: fusB)
        encodeResize(src: fusB, inH: h8, inW: w8, dst: fusA, outH: height, outW: width, Cch: Hch)
        encodeConv3x3Direct(src: fusA, H: height, W: width, Cin: Hch, wTap: headC2W, bias: headC2B, Cout: Hch, preReLU: false, skip: nil, postReLU: true, dst: fusB)
        var hc3Args = HeadConv3Args(pixels: UInt32(outCount), C: UInt32(Hch))
        dispatch1D(psoHeadConv3, count: outCount) {
            enc.setBuffer(fusB, offset: 0, index: 0)
            enc.setBuffer(headC3W.buffer, offset: headC3W.offset, index: 1)
            enc.setBuffer(headC3B.buffer, offset: headC3B.offset, index: 2)
            enc.setBuffer(outBuf, offset: 0, index: 3)
            enc.setBytes(&hc3Args, length: MemoryLayout<HeadConv3Args>.size, index: 4)
        }

        enc.endEncoding()
        // Opt-in spatial descriptors from the same inference. Ordinary
        // depth requests do not allocate, blit or expose a feature plane.
        var plane: MTLBuffer?
        if patches != nil {
            let bytes = numPatches * C * MemoryLayout<Float>.stride
            guard let shared = device.makeBuffer(length: bytes * 1, options: .storageModeShared),
                  let copy = cb.makeBlitCommandEncoder() else {
                throw NativeDepthError.inferenceFailed("Patch transfer failed")
            }
            copy.copy(from: stageBufs[3], sourceOffset: 0, to: shared, destinationOffset: bytes * 0, size: bytes)
            copy.endEncoding()
            plane = shared
        }
        cb.commit()
        cb.waitUntilCompleted()
        if let err = cb.error {
            throw NativeDepthError.inferenceFailed("Metal command buffer error: \(err.localizedDescription)")
        }

        var output = [Float](repeating: 0, count: outCount)
        memcpy(&output, outBuf.contents(), outCount * 4)
        for v in output {
            if !v.isFinite {
                throw NativeDepthError.inferenceFailed("Non-finite depth value detected")
            }
        }
        if let plane, let patches {
            patches(UnsafeRawBufferPointer(start: plane.contents(), count: numPatches * C * 4 * 1))
        }
        return output
    }

    // MARK: - Exact PyTorch Bicubic Positional Embedding Interpolation (align_corners=False, antialias=False)

    private func getPosEmbed(ph: Int, pw: Int) throws -> TensorSlice {
        let key = (ph << 16) | pw
        if let cached = posCache[key] {
            return cached
        }
        let G = Self.baseGrid
        let C = Self.hiddenSize

        @inline(__always)
        func cubicWeights(_ t: Double) -> (Double, Double, Double, Double) {
            let a = -0.75
            let t1 = t + 1.0
            let w0 = ((a * t1 - 5.0 * a) * t1 + 8.0 * a) * t1 - 4.0 * a
            let w1 = ((a + 2.0) * t - (a + 3.0)) * t * t + 1.0
            let u = 1.0 - t
            let w2 = ((a + 2.0) * u - (a + 3.0)) * u * u + 1.0
            let w3 = 1.0 - w0 - w1 - w2
            return (w0, w1, w2, w3)
        }

        struct Tap {
            let i0: Int, i1: Int, i2: Int, i3: Int
            let w0: Float, w1: Float, w2: Float, w3: Float
        }

        func buildTaps(inSize: Int, outSize: Int) -> [Tap] {
            let scale = Double(inSize) / Double(outSize)
            var taps: [Tap] = []
            taps.reserveCapacity(outSize)
            let last = inSize - 1
            for i in 0..<outSize {
                let realX = (Double(i) + 0.5) * scale - 0.5
                let ix = Int(floor(realX))
                let t = realX - Double(ix)
                let (w0, w1, w2, w3) = cubicWeights(t)
                taps.append(Tap(
                    i0: max(0, min(last, ix - 1)),
                    i1: max(0, min(last, ix)),
                    i2: max(0, min(last, ix + 1)),
                    i3: max(0, min(last, ix + 2)),
                    w0: Float(w0), w1: Float(w1), w2: Float(w2), w3: Float(w3)
                ))
            }
            return taps
        }

        let xTaps = buildTaps(inSize: G, outSize: pw)
        let yTaps = buildTaps(inSize: G, outSize: ph)

        var horiz = [Float](repeating: 0, count: G * pw * C)
        patchPosFloats.withUnsafeBufferPointer { src in
            horiz.withUnsafeMutableBufferPointer { dst in
                for y in 0..<G {
                    let rowBase = y * G * C
                    let outRowBase = y * pw * C
                    for x in 0..<pw {
                        let tx = xTaps[x]
                        let s0 = rowBase + tx.i0 * C
                        let s1 = rowBase + tx.i1 * C
                        let s2 = rowBase + tx.i2 * C
                        let s3 = rowBase + tx.i3 * C
                        let d = outRowBase + x * C
                        let w0 = tx.w0, w1 = tx.w1, w2 = tx.w2, w3 = tx.w3
                        for c in 0..<C {
                            dst[d + c] = src[s0 + c] * w0 + src[s1 + c] * w1 + src[s2 + c] * w2 + src[s3 + c] * w3
                        }
                    }
                }
            }
        }

        let seqLen = 1 + ph * pw
        guard let buf = device.makeBuffer(length: seqLen * C * 4, options: .storageModeShared) else {
            throw NativeDepthError.inferenceFailed("Failed to allocate posEmbed MTLBuffer")
        }
        let outPtr = buf.contents().bindMemory(to: Float.self, capacity: seqLen * C)
        for c in 0..<C { outPtr[c] = clsPosFloats[c] }

        horiz.withUnsafeBufferPointer { src in
            for y in 0..<ph {
                let ty = yTaps[y]
                let r0 = ty.i0 * pw * C
                let r1 = ty.i1 * pw * C
                let r2 = ty.i2 * pw * C
                let r3 = ty.i3 * pw * C
                let w0 = ty.w0, w1 = ty.w1, w2 = ty.w2, w3 = ty.w3
                let dstRow = (1 + y * pw) * C
                let rowElems = pw * C
                for k in 0..<rowElems {
                    outPtr[dstRow + k] = src[r0 + k] * w0 + src[r1 + k] * w1 + src[r2 + k] * w2 + src[r3 + k] * w3
                }
            }
        }

        let sl = TensorSlice(buffer: buf, offset: 0, shape: [1, seqLen, C])
        if posCache.count < 16 {
            posCache[key] = sl
        }
        return sl
    }

    // MARK: - Strict Config Validation (Parity with offline_depth.py _validate_fast_config)

    private static func validateConfig(at url: URL) throws {
        let attrs = try FileManager.default.attributesOfItem(atPath: url.path)
        let fsize = (attrs[.size] as? NSNumber)?.intValue ?? -1
        guard fsize > 0 && fsize <= 1024 * 1024 else {
            throw NativeDepthError.invalidConfig("config.json size out of range: \(fsize)")
        }
        let data = try Data(contentsOf: url)
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw NativeDepthError.invalidConfig("config.json root is not an object")
        }
        let ignoredKeys: Set<String> = ["_name_or_path", "_commit_hash", "transformers_version", "initializer_range"]
        let filtered = root.filter { !ignoredKeys.contains($0.key) }

        let expectedTopKeys: Set<String> = [
            "model_type", "architectures", "torch_dtype", "backbone", "backbone_config",
            "patch_size", "fusion_hidden_size", "head_hidden_size", "head_in_index",
            "neck_hidden_sizes", "reassemble_factors", "reassemble_hidden_size", "use_pretrained_backbone"
        ]
        guard Set(filtered.keys) == expectedTopKeys,
              (filtered["model_type"] as? String) == "depth_anything",
              (filtered["architectures"] as? [String]) == ["DepthAnythingForDepthEstimation"],
              (filtered["torch_dtype"] as? String) == "float32",
              filtered["backbone"] is NSNull,
              (filtered["patch_size"] as? Int) == 14,
              (filtered["fusion_hidden_size"] as? Int) == 64,
              (filtered["head_hidden_size"] as? Int) == 32,
              (filtered["head_in_index"] as? Int) == -1,
              (filtered["neck_hidden_sizes"] as? [Int]) == [48, 96, 192, 384],
              (filtered["reassemble_hidden_size"] as? Int) == 384,
              (filtered["use_pretrained_backbone"] as? Bool) == false else {
            throw NativeDepthError.invalidConfig("Top-level Depth Anything V2 Small config mismatch")
        }
        guard let rf = filtered["reassemble_factors"] as? [NSNumber],
              rf.map({ $0.doubleValue }) == [4.0, 2.0, 1.0, 0.5] else {
            throw NativeDepthError.invalidConfig("reassemble_factors mismatch")
        }
        guard let bb = filtered["backbone_config"] as? [String: Any] else {
            throw NativeDepthError.invalidConfig("Missing backbone_config")
        }
        let expectedBbKeys: Set<String> = [
            "model_type", "architectures", "hidden_size", "image_size", "num_attention_heads",
            "out_features", "out_indices", "patch_size", "reshape_hidden_states", "torch_dtype"
        ]
        guard Set(bb.keys) == expectedBbKeys,
              (bb["model_type"] as? String) == "dinov2",
              (bb["architectures"] as? [String]) == ["Dinov2Model"],
              (bb["hidden_size"] as? Int) == 384,
              (bb["image_size"] as? Int) == 518,
              (bb["num_attention_heads"] as? Int) == 6,
              (bb["out_features"] as? [String]) == ["stage3", "stage6", "stage9", "stage12"],
              (bb["out_indices"] as? [Int]) == [3, 6, 9, 12],
              (bb["patch_size"] as? Int) == 14,
              (bb["reshape_hidden_states"] as? Bool) == false,
              (bb["torch_dtype"] as? String) == "float32" else {
            throw NativeDepthError.invalidConfig("backbone_config mismatch")
        }
    }

    // MARK: - Safe Bounds-Checked Memory-Mapped Safetensors Loader

    private struct RawMeta {
        let shape: [Int]
        let byteOffset: Int
    }

    private static func expectedTensorSpecs() -> [String: [Int]] {
        let C = hiddenSize, P = patchSize, G = baseGrid, L = numLayers, M = mlpDim, Fch = fusionCh, Hch = headCh
        var specs: [String: [Int]] = [
            "backbone.embeddings.cls_token": [1, 1, C],
            "backbone.embeddings.patch_embeddings.projection.weight": [C, 3, P, P],
            "backbone.embeddings.patch_embeddings.projection.bias": [C],
            "backbone.embeddings.position_embeddings": [1, 1 + G * G, C],
            "backbone.layernorm.weight": [C],
            "backbone.layernorm.bias": [C],
            "head.conv1.weight": [Hch, Fch, 3, 3],
            "head.conv1.bias": [Hch],
            "head.conv2.weight": [Hch, Hch, 3, 3],
            "head.conv2.bias": [Hch],
            "head.conv3.weight": [1, Hch, 1, 1],
            "head.conv3.bias": [1],
        ]
        for i in 0..<L {
            let p = "backbone.encoder.layer.\(i)."
            specs[p + "norm1.weight"] = [C]
            specs[p + "norm1.bias"] = [C]
            specs[p + "attention.attention.query.weight"] = [C, C]
            specs[p + "attention.attention.query.bias"] = [C]
            specs[p + "attention.attention.key.weight"] = [C, C]
            specs[p + "attention.attention.key.bias"] = [C]
            specs[p + "attention.attention.value.weight"] = [C, C]
            specs[p + "attention.attention.value.bias"] = [C]
            specs[p + "attention.output.dense.weight"] = [C, C]
            specs[p + "attention.output.dense.bias"] = [C]
            specs[p + "layer_scale1.lambda1"] = [C]
            specs[p + "norm2.weight"] = [C]
            specs[p + "norm2.bias"] = [C]
            specs[p + "mlp.fc1.weight"] = [M, C]
            specs[p + "mlp.fc1.bias"] = [M]
            specs[p + "mlp.fc2.weight"] = [C, M]
            specs[p + "mlp.fc2.bias"] = [C]
            specs[p + "layer_scale2.lambda1"] = [C]
        }
        for j in 0..<4 {
            let nc = neckChannels[j]
            let factor = reassembleFactors[j]
            let rp = "neck.reassemble_stage.layers.\(j)."
            specs[rp + "projection.weight"] = [nc, C, 1, 1]
            specs[rp + "projection.bias"] = [nc]
            if factor == 4.0 {
                specs[rp + "resize.weight"] = [nc, nc, 4, 4]
                specs[rp + "resize.bias"] = [nc]
            } else if factor == 2.0 {
                specs[rp + "resize.weight"] = [nc, nc, 2, 2]
                specs[rp + "resize.bias"] = [nc]
            } else if factor == 0.5 {
                specs[rp + "resize.weight"] = [nc, nc, 3, 3]
                specs[rp + "resize.bias"] = [nc]
            }
            specs["neck.convs.\(j).weight"] = [Fch, nc, 3, 3]
        }
        for j in 0..<4 {
            let fp = "neck.fusion_stage.layers.\(j)."
            specs[fp + "residual_layer1.convolution1.weight"] = [Fch, Fch, 3, 3]
            specs[fp + "residual_layer1.convolution1.bias"] = [Fch]
            specs[fp + "residual_layer1.convolution2.weight"] = [Fch, Fch, 3, 3]
            specs[fp + "residual_layer1.convolution2.bias"] = [Fch]
            specs[fp + "residual_layer2.convolution1.weight"] = [Fch, Fch, 3, 3]
            specs[fp + "residual_layer2.convolution1.bias"] = [Fch]
            specs[fp + "residual_layer2.convolution2.weight"] = [Fch, Fch, 3, 3]
            specs[fp + "residual_layer2.convolution2.bias"] = [Fch]
            specs[fp + "projection.weight"] = [Fch, Fch, 1, 1]
            specs[fp + "projection.bias"] = [Fch]
        }
        return specs
    }

    private static func loadAndValidateSafetensors(at url: URL, device: MTLDevice) throws -> (MTLBuffer, UnsafeRawPointer, [String: RawMeta]) {
        let fd = open(url.path, O_RDONLY)
        guard fd >= 0 else {
            throw NativeDepthError.invalidSafetensors("Cannot open \(url.path): errno=\(errno)")
        }
        defer { close(fd) }

        var st = stat()
        guard fstat(fd, &st) == 0 else {
            throw NativeDepthError.invalidSafetensors("fstat failed: errno=\(errno)")
        }
        let fileSize = Int(st.st_size)
        guard fileSize >= 16 && fileSize <= 2 * 1024 * 1024 * 1024 else {
            throw NativeDepthError.invalidSafetensors("Invalid file size: \(fileSize)")
        }

        let pageSize = Int(getpagesize())
        let mappedLen = ((fileSize + pageSize - 1) / pageSize) * pageSize
        let rawMap = mmap(nil, fileSize, PROT_READ, MAP_PRIVATE, fd, 0)
        guard let mapPtr = rawMap, mapPtr != MAP_FAILED else {
            throw NativeDepthError.invalidSafetensors("mmap failed: errno=\(errno)")
        }

        var hdrLenLE: UInt64 = 0
        memcpy(&hdrLenLE, mapPtr, 8)
        let hdrLen64 = UInt64(littleEndian: hdrLenLE)
        guard hdrLen64 >= 2 && hdrLen64 <= 16 * 1024 * 1024,
              hdrLen64 <= UInt64(fileSize - 8) else {
            munmap(mapPtr, fileSize)
            throw NativeDepthError.invalidSafetensors("Invalid header length: \(hdrLen64)")
        }
        let hdrLen = Int(hdrLen64)
        let dataStart = 8 + hdrLen
        let dataLen = fileSize - dataStart

        let hdrData = Data(bytesNoCopy: mapPtr.advanced(by: 8), count: hdrLen, deallocator: .none)
        guard let hdrObj = try? JSONSerialization.jsonObject(with: hdrData) as? [String: Any] else {
            munmap(mapPtr, fileSize)
            throw NativeDepthError.invalidSafetensors("Failed to parse safetensors JSON header")
        }

        let expected = expectedTensorSpecs()
        let allowedUnused: Set<String> = ["backbone.embeddings.mask_token"]
        var metas: [String: RawMeta] = [:]
        metas.reserveCapacity(expected.count)

        for (key, val) in hdrObj {
            if key == "__metadata__" { continue }
            guard let entry = val as? [String: Any],
                  let dtype = entry["dtype"] as? String,
                  let shapeNums = entry["shape"] as? [NSNumber],
                  let offsets = entry["data_offsets"] as? [NSNumber],
                  offsets.count == 2 else {
                munmap(mapPtr, fileSize)
                throw NativeDepthError.invalidSafetensors("Malformed tensor entry: \(key)")
            }
            let start = offsets[0].intValue
            let end = offsets[1].intValue
            guard start >= 0 && end >= start && end <= dataLen else {
                munmap(mapPtr, fileSize)
                throw NativeDepthError.invalidSafetensors("Out-of-bounds offsets for \(key)")
            }
            if allowedUnused.contains(key) { continue }
            guard let expShape = expected[key] else {
                munmap(mapPtr, fileSize)
                throw NativeDepthError.invalidSafetensors("Unexpected additional tensor: \(key)")
            }
            guard dtype == "F32" else {
                munmap(mapPtr, fileSize)
                throw NativeDepthError.invalidSafetensors("Tensor \(key) dtype \(dtype) != F32")
            }
            let shape = shapeNums.map { $0.intValue }
            guard shape == expShape else {
                munmap(mapPtr, fileSize)
                throw NativeDepthError.invalidSafetensors("Tensor \(key) shape \(shape) != expected \(expShape)")
            }
            var elemCount: Int = 1
            for dim in shape {
                let (next, overflow) = elemCount.multipliedReportingOverflow(by: dim)
                guard dim > 0 && !overflow else {
                    munmap(mapPtr, fileSize)
                    throw NativeDepthError.invalidSafetensors("Overflow in shape for \(key)")
                }
                elemCount = next
            }
            let (expBytes, ov2) = elemCount.multipliedReportingOverflow(by: 4)
            guard !ov2 && (end - start) == expBytes else {
                munmap(mapPtr, fileSize)
                throw NativeDepthError.invalidSafetensors("Tensor \(key) byte length mismatch")
            }
            let absOffset = dataStart + start
            guard absOffset % 4 == 0 else {
                munmap(mapPtr, fileSize)
                throw NativeDepthError.invalidSafetensors("Tensor \(key) offset not 4-byte aligned")
            }
            metas[key] = RawMeta(shape: shape, byteOffset: absOffset)
        }

        if metas.count != expected.count {
            let missing = Set(expected.keys).subtracting(metas.keys)
            munmap(mapPtr, fileSize)
            throw NativeDepthError.invalidSafetensors("Missing required tensors: \(missing.prefix(5))")
        }

        if let mtlBuf = device.makeBuffer(
            bytesNoCopy: mapPtr,
            length: mappedLen,
            options: .storageModeShared,
            deallocator: { ptr, _ in munmap(ptr, fileSize) }
        ) {
            return (mtlBuf, UnsafeRawPointer(mapPtr), metas)
        }

        guard let copyBuf = device.makeBuffer(bytes: mapPtr, length: fileSize, options: .storageModeShared) else {
            munmap(mapPtr, fileSize)
            throw NativeDepthError.invalidSafetensors("Failed to allocate Metal buffer for weights")
        }
        munmap(mapPtr, fileSize)
        return (copyBuf, UnsafeRawPointer(copyBuf.contents()), metas)
    }
}

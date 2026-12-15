"""Local inverse depth for Companion. Each field is <II width, height then <f4 pixels.

The direct path reconstructs the standard Depth Anything V2 Small network from
local safetensors. Other configurations use the local Transformers provider.
Set BLUEDRAFT_DEPTH_DIRECT=0 to compare with the reference implementation.
"""
import os
import errno

os.environ.update(
    HF_HUB_OFFLINE="1",
    TRANSFORMERS_OFFLINE="1",
    HF_HUB_DISABLE_TELEMETRY="1",
    DO_NOT_TRACK="1",
    TOKENIZERS_PARALLELISM="false",
)

from collections import OrderedDict
import hashlib
import io
import json
from pathlib import Path
import struct
import sys

from PIL import Image, ImageOps
import torch
import torch.nn.functional as F


_MEAN = (0.485, 0.456, 0.406)
_STD = (0.229, 0.224, 0.225)


def _validate_fast_config(cfg):
    """Accept only the configuration covered by on-device parity tests.

    Keep these checks in terms of the computation, independent of the model's
    directory, commit, subject or camera. A new option needs a compatibility
    check before we may skip the canonical loader.
    """
    if not isinstance(cfg, dict):
        return None
    architecture = {k: v for k, v in cfg.items() if k not in {
        "_name_or_path", "_commit_hash", "transformers_version", "initializer_range",
    }}
    if architecture != {
        "model_type": "depth_anything",
        "architectures": ["DepthAnythingForDepthEstimation"],
        "torch_dtype": "float32",
        "backbone": None,
        "backbone_config": {
            "model_type": "dinov2",
            "architectures": ["Dinov2Model"],
            "hidden_size": 384,
            "image_size": 518,
            "num_attention_heads": 6,
            "out_features": ["stage3", "stage6", "stage9", "stage12"],
            "out_indices": [3, 6, 9, 12],
            "patch_size": 14,
            "reshape_hidden_states": False,
            "torch_dtype": "float32",
        },
        "patch_size": 14,
        "fusion_hidden_size": 64,
        "head_hidden_size": 32,
        "head_in_index": -1,
        "neck_hidden_sizes": [48, 96, 192, 384],
        "reassemble_factors": [4, 2, 1, 0.5],
        "reassemble_hidden_size": 384,
        "use_pretrained_backbone": False,
    }:
        return None
    return {
        "hidden_size": 384, "num_heads": 6, "head_dim": 64, "patch_size": 14,
        "base_grid": 37, "num_layers": 12, "ln_eps": 1e-6,
        "out_indices": (3, 6, 9, 12),
        "neck_hidden_sizes": (48, 96, 192, 384), "reassemble_factors": (4, 2, 1, 0.5),
        "fusion_hidden_size": 64, "head_hidden_size": 32,
    }


def _check_tensor(sd, key, expected_shape):
    t = sd.get(key)
    if t is None or tuple(t.shape) != tuple(expected_shape) or t.dtype != torch.float32:
        raise ValueError(f"Unexpected tensor {key}: got {None if t is None else (tuple(t.shape), t.dtype)} expected {(tuple(expected_shape), torch.float32)}")
    return t


class DirectDepthAnythingV2:
    """Direct functional PyTorch runner for validated Depth-Anything-V2 (DINOv2 + DPT) safetensors."""

    def __init__(self, root: Path, spec: dict, device: str):
        from safetensors.torch import load_file

        self.spec = spec
        # Mmap on CPU first (~2ms): validate exact tensor keys, shapes & dtypes before allocating device memory,
        # skip unused tensors (e.g. mask_token), and stream asynchronously to MPS with non_blocking=True.
        sd = load_file(str(root / "model.safetensors"), device="cpu")
        nb = device == "mps"
        bound = set()

        def bind(key, expected_shape):
            t = _check_tensor(sd, key, expected_shape)
            bound.add(key)
            return t.to(device, non_blocking=nb) if device != "cpu" else t

        C = spec["hidden_size"]
        P = spec["patch_size"]
        G = spec["base_grid"]
        L = spec["num_layers"]
        F_ch = spec["fusion_hidden_size"]
        H_ch = spec["head_hidden_size"]

        # Validate & bind backbone embeddings
        self.cls_token = bind("backbone.embeddings.cls_token", (1, 1, C))
        self.patch_w = bind("backbone.embeddings.patch_embeddings.projection.weight", (C, 3, P, P))
        self.patch_b = bind("backbone.embeddings.patch_embeddings.projection.bias", (C,))
        pos = bind("backbone.embeddings.position_embeddings", (1, 1 + G * G, C))
        self.cls_pos = pos[:, :1, :]
        # Pre-transpose patch position grid once: (1, C, G, G)
        self.patch_pos_grid = pos[:, 1:, :].reshape(1, G, G, C).permute(0, 3, 1, 2).contiguous()
        self.pos_cache = {(G, G): pos}

        # Ensure exact layer count matches weights (never silently truncate deeper backbones)
        if f"backbone.encoder.layer.{L}.norm1.weight" in sd:
            raise ValueError(f"Unexpected extra encoder layer {L} beyond configured num_layers={L}")

        # Validate & bind transformer encoder layers
        self.layers = []
        fc1_0 = sd.get("backbone.encoder.layer.0.mlp.fc1.weight")
        if fc1_0 is None or fc1_0.ndim != 2:
            raise ValueError("Missing backbone.encoder.layer.0.mlp.fc1.weight")
        mlp_dim = int(fc1_0.shape[0])
        for i in range(L):
            p = f"backbone.encoder.layer.{i}."
            n1w = bind(p + "norm1.weight", (C,))
            n1b = bind(p + "norm1.bias", (C,))
            qw = bind(p + "attention.attention.query.weight", (C, C))
            qb = bind(p + "attention.attention.query.bias", (C,))
            kw = bind(p + "attention.attention.key.weight", (C, C))
            kb = bind(p + "attention.attention.key.bias", (C,))
            vw = bind(p + "attention.attention.value.weight", (C, C))
            vb = bind(p + "attention.attention.value.bias", (C,))
            qkv = (qw, qb, kw, kb, vw, vb)
            ow = bind(p + "attention.output.dense.weight", (C, C))
            ob = bind(p + "attention.output.dense.bias", (C,))
            ls1 = bind(p + "layer_scale1.lambda1", (C,))
            n2w = bind(p + "norm2.weight", (C,))
            n2b = bind(p + "norm2.bias", (C,))
            fc1w = bind(p + "mlp.fc1.weight", (mlp_dim, C))
            fc1b = bind(p + "mlp.fc1.bias", (mlp_dim,))
            fc2w = bind(p + "mlp.fc2.weight", (C, mlp_dim))
            fc2b = bind(p + "mlp.fc2.bias", (C,))
            ls2 = bind(p + "layer_scale2.lambda1", (C,))
            self.layers.append((n1w, n1b, qkv, ow, ob, ls1, n2w, n2b, fc1w, fc1b, fc2w, fc2b, ls2))
        self.out_set = set(spec["out_indices"])

        self.final_ln_w = bind("backbone.layernorm.weight", (C,))
        self.final_ln_b = bind("backbone.layernorm.bias", (C,))

        # Validate & bind DPT reassemble + convs
        self.reassemble = []
        self.neck_convs = []
        for j, (nc, factor) in enumerate(zip(spec["neck_hidden_sizes"], spec["reassemble_factors"])):
            rp = f"neck.reassemble_stage.layers.{j}."
            pw = bind(rp + "projection.weight", (nc, C, 1, 1))
            pb = bind(rp + "projection.bias", (nc,))
            if factor == 4:
                rw = bind(rp + "resize.weight", (nc, nc, 4, 4))
                rb = bind(rp + "resize.bias", (nc,))
            elif factor == 2:
                rw = bind(rp + "resize.weight", (nc, nc, 2, 2))
                rb = bind(rp + "resize.bias", (nc,))
            elif factor == 1:
                rw = rb = None
            elif factor == 0.5:
                rw = bind(rp + "resize.weight", (nc, nc, 3, 3))
                rb = bind(rp + "resize.bias", (nc,))
            else:
                raise ValueError(f"Unsupported factor {factor}")
            self.reassemble.append((pw, pb, factor, rw, rb))
            self.neck_convs.append(bind(f"neck.convs.{j}.weight", (F_ch, nc, 3, 3)))

        # Validate & bind DPT fusion stage (layers 0..3 correspond to coarsest -> finest)
        self.fusion = []
        for j in range(4):
            fp = f"neck.fusion_stage.layers.{j}."
            r1c1w = bind(fp + "residual_layer1.convolution1.weight", (F_ch, F_ch, 3, 3))
            r1c1b = bind(fp + "residual_layer1.convolution1.bias", (F_ch,))
            r1c2w = bind(fp + "residual_layer1.convolution2.weight", (F_ch, F_ch, 3, 3))
            r1c2b = bind(fp + "residual_layer1.convolution2.bias", (F_ch,))
            r2c1w = bind(fp + "residual_layer2.convolution1.weight", (F_ch, F_ch, 3, 3))
            r2c1b = bind(fp + "residual_layer2.convolution1.bias", (F_ch,))
            r2c2w = bind(fp + "residual_layer2.convolution2.weight", (F_ch, F_ch, 3, 3))
            r2c2b = bind(fp + "residual_layer2.convolution2.bias", (F_ch,))
            projw = bind(fp + "projection.weight", (F_ch, F_ch, 1, 1))
            projb = bind(fp + "projection.bias", (F_ch,))
            self.fusion.append((r1c1w, r1c1b, r1c2w, r1c2b, r2c1w, r2c1b, r2c2w, r2c2b, projw, projb))

        # Validate & bind depth head
        self.head_c1w = bind("head.conv1.weight", (H_ch, F_ch, 3, 3))
        self.head_c1b = bind("head.conv1.bias", (H_ch,))
        self.head_c2w = bind("head.conv2.weight", (H_ch, H_ch, 3, 3))
        self.head_c2b = bind("head.conv2.bias", (H_ch,))
        self.head_c3w = bind("head.conv3.weight", (1, H_ch, 1, 1))
        self.head_c3b = bind("head.conv3.bias", (1,))

        if set(sd).difference(bound, {"backbone.embeddings.mask_token"}):
            raise ValueError("Additional tensors require the standard loader")

        # Precompute normalization constants on CPU (avoids compiling 4 MPS cast/norm shaders on cold call 1
        # and matches unmodified CPU float32 normalization bit-for-bit)
        self.mean = torch.tensor(_MEAN, dtype=torch.float32).view(1, 3, 1, 1)
        self.std = torch.tensor(_STD, dtype=torch.float32).view(1, 3, 1, 1)

    def _pos_embed(self, ph: int, pw: int) -> torch.Tensor:
        key = (ph, pw)
        cached = self.pos_cache.get(key)
        if cached is not None:
            return cached
        # Match standard DINOv2 bicubic interpolation (align_corners=False, antialias=False)
        interp = F.interpolate(
            self.patch_pos_grid,
            size=(ph, pw),
            mode="bicubic",
            align_corners=False,
        )
        C = self.spec["hidden_size"]
        patch_pos = interp.permute(0, 2, 3, 1).reshape(1, ph * pw, C)
        full = torch.cat((self.cls_pos, patch_pos), dim=1)
        if len(self.pos_cache) < 16:
            self.pos_cache[key] = full
        return full

    def forward(self, pixel_values: torch.Tensor) -> torch.Tensor:
        C = self.spec["hidden_size"]
        P = self.spec["patch_size"]
        H_num = self.spec["num_heads"]
        H_dim = self.spec["head_dim"]
        eps = self.spec["ln_eps"]
        _, _, H, W = pixel_values.shape
        ph, pw = H // P, W // P

        # Patch embedding + CLS + interpolated positional embeddings
        x = F.conv2d(pixel_values, self.patch_w, self.patch_b, stride=P)
        x = x.flatten(2).transpose(1, 2)
        x = torch.cat((self.cls_token, x), dim=1)
        x = x + self._pos_embed(ph, pw)

        N = 1 + ph * pw
        stages = []
        for idx, layer in enumerate(self.layers, start=1):
            n1w, n1b, qkv, ow, ob, ls1, n2w, n2b, fc1w, fc1b, fc2w, fc2b, ls2 = layer
            h = F.layer_norm(x, (C,), n1w, n1b, eps)
            q = F.linear(h, qkv[0], qkv[1])
            k = F.linear(h, qkv[2], qkv[3])
            v = F.linear(h, qkv[4], qkv[5])
            q = q.view(1, N, H_num, H_dim).transpose(1, 2)
            k = k.view(1, N, H_num, H_dim).transpose(1, 2)
            v = v.view(1, N, H_num, H_dim).transpose(1, 2)
            attn = F.scaled_dot_product_attention(q, k, v)
            attn = attn.transpose(1, 2).reshape(1, N, C)
            x = x + F.linear(attn, ow, ob) * ls1

            h = F.layer_norm(x, (C,), n2w, n2b, eps)
            mlp = F.linear(F.gelu(F.linear(h, fc1w, fc1b)), fc2w, fc2b)
            x = x + mlp * ls2

            if idx in self.out_set:
                stages.append(F.layer_norm(x, (C,), self.final_ln_w, self.final_ln_b, eps))

        # DPT Reassemble + neck 3x3 projections
        feats = []
        for s_tok, (proj_w, proj_b, factor, res_w, res_b), conv_w in zip(stages, self.reassemble, self.neck_convs):
            f = s_tok[:, 1:, :].transpose(1, 2).reshape(1, C, ph, pw)
            f = F.conv2d(f, proj_w, proj_b)
            if factor == 4:
                f = F.conv_transpose2d(f, res_w, res_b, stride=4)
            elif factor == 2:
                f = F.conv_transpose2d(f, res_w, res_b, stride=2)
            elif factor == 0.5:
                f = F.conv2d(f, res_w, res_b, stride=2, padding=1)
            feats.append(F.conv2d(f, conv_w, None, padding=1))

        # DPT Fusion (deepest feats[3] -> shallowest feats[0] through fusion layers 0..3)
        fused = None
        for idx, feat in enumerate(reversed(feats)):
            r1c1w, r1c1b, r1c2w, r1c2b, r2c1w, r2c1b, r2c2w, r2c2b, projw, projb = self.fusion[idx]
            if fused is None:
                fused = feat
            else:
                r1 = F.conv2d(F.relu(feat), r1c1w, r1c1b, padding=1)
                r1 = F.conv2d(F.relu(r1), r1c2w, r1c2b, padding=1)
                fused = fused + (feat + r1)
            r2 = F.conv2d(F.relu(fused), r2c1w, r2c1b, padding=1)
            r2 = F.conv2d(F.relu(r2), r2c2w, r2c2b, padding=1)
            fused = fused + r2
            if idx < 3:
                target_hw = feats[2 - idx].shape[-2:]
                fused = F.interpolate(fused, size=target_hw, mode="bilinear", align_corners=True)
            else:
                fused = F.interpolate(fused, scale_factor=2.0, mode="bilinear", align_corners=True)
            fused = F.conv2d(fused, projw, projb)

        # Depth Head
        d = F.conv2d(fused, self.head_c1w, self.head_c1b, padding=1)
        d = F.interpolate(d, size=(H, W), mode="bilinear", align_corners=True)
        d = F.relu(F.conv2d(d, self.head_c2w, self.head_c2b, padding=1))
        d = F.relu(F.conv2d(d, self.head_c3w, self.head_c3b))
        return d[0, 0]


def _load_runner(root: Path, device: str):
    """Load fast direct Depth-Anything-V2 runner if config/weights match; else safe local transformers fallback."""
    cfg_path = root / "config.json"
    if os.environ.get("BLUEDRAFT_DEPTH_DIRECT") != "0" and cfg_path.is_file():
        spec = None
        try:
            with open(cfg_path, "rb") as cf:
                raw_cfg = cf.read(1024 * 1024 + 1)
            if len(raw_cfg) <= 1024 * 1024:
                spec = _validate_fast_config(json.loads(raw_cfg.decode("utf-8")))
        except (OSError, UnicodeDecodeError, ValueError):
            spec = None
        if spec is not None:
            try:
                runner = DirectDepthAnythingV2(root, spec, device)
                return runner.forward, runner.mean, runner.std, "direct"
            except (ValueError, ImportError):
                # Key/shape mismatch for an extended variant -> fall back safely to local-only transformers
                pass

    from transformers import AutoModelForDepthEstimation

    model = (
        AutoModelForDepthEstimation.from_pretrained(
            str(root), local_files_only=True, trust_remote_code=False, use_safetensors=True
        )
        .eval()
        .to(device)
    )
    mean = torch.tensor(_MEAN, dtype=torch.float32).view(1, 3, 1, 1)
    std = torch.tensor(_STD, dtype=torch.float32).view(1, 3, 1, 1)
    return (lambda x: model(pixel_values=x).predicted_depth[0]), mean, std, "transformers_fallback"


def main(argv):
    service = len(argv) == 2 and argv[1] == "--worker"
    if not service and (len(argv) < 3 or len(argv) % 2 != 1):
        raise SystemExit("offline_depth.py SNAPSHOT IMAGE MAP [IMAGE MAP...]")
    root = Path(argv[0]).resolve(strict=True)
    if not (root / "model.safetensors").is_file():
        raise SystemExit("Missing local weights")
    torch.set_num_threads(min(6, os.cpu_count() or 1))
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    if os.environ.get("BLUEDRAFT_DEPTH_DEVICE") in ("cpu", "mps"):
        device = os.environ["BLUEDRAFT_DEPTH_DEVICE"]

    infer_fn, mean, std, _backend = _load_runner(root, device)

    with torch.inference_mode():
        cache = OrderedDict()

        def estimate(src):
            # The worker lifetime is scoped to a single immutable weights snapshot.
            with open(src, "rb") as source:
                data = source.read(24 * 1024 * 1024 + 1)
            if len(data) > 24 * 1024 * 1024:
                raise ValueError("Image too large")
            key = hashlib.sha256(data).digest()
            if key in cache:
                cache.move_to_end(key)
                return cache[key]
            with Image.open(io.BytesIO(data)) as im:
                if im.width * im.height > 48_000_000:
                    raise ValueError("Image too large")
                im = ImageOps.exif_transpose(im)
                if "A" in im.getbands() or "transparency" in im.info:
                    cut = im.convert("RGBA")
                    im = Image.new("RGB", cut.size, (110, 110, 110))
                    im.paste(cut, mask=cut.getchannel("A"))
                else:
                    im = im.convert("RGB")
                s = min(518 / min(im.size), 868 / max(im.size))
                w_in, h_in = [max(14, round(n * s / 14) * 14) for n in im.size]
                resized = im.resize((w_in, h_in), Image.Resampling.BICUBIC)
                # Zero-numpy path: uint8 bytes -> CPU float32 normalized -> async transfer to target device
                raw = bytearray(resized.tobytes())
                t = torch.frombuffer(raw, dtype=torch.uint8).view(h_in, w_in, 3).permute(2, 0, 1).unsqueeze(0)
                x = t.to(dtype=torch.float32).div_(255.0).sub_(mean).div_(std)
                if device != "cpu":
                    x = x.to(device=device, non_blocking=True)
                disp = infer_fn(x).float().cpu().contiguous()
                if not torch.isfinite(disp).all().item():
                    raise ValueError("No reliable depth")
                if (disp.max() - disp.min()).item() < 1e-5:
                    raise ValueError("No reliable depth")
                h, w = disp.shape
                raw_f32 = disp.numpy().astype("<f4", copy=False).tobytes()
                field = struct.pack("<II", w, h) + raw_f32
                cache[key] = field
                if len(cache) > 6:
                    cache.popitem(last=False)
                return field

        def batch(pairs):
            for src, dst in pairs:
                field = estimate(src)
                with open(dst, "xb") as out:
                    out.write(field)

        if service:
            primed = False
            for request in sys.stdin:
                try:
                    pairs = json.loads(request)
                    if not pairs and not primed:
                        # Pay the first kernel compilation cost while framing.
                        infer_fn(torch.zeros(1, 3, 518, 518, device=device))[0, 0].item()
                    batch(pairs)
                    primed = True
                    print("ok", flush=True)
                except OSError as error:
                    full = error.errno in (errno.ENOSPC, getattr(errno, "EDQUOT", -1))
                    print("storage" if full else "failed", flush=True)
                except Exception:
                    # Keep image data and local file paths out of the protocol.
                    print("failed", flush=True)
        else:
            batch(zip(argv[1::2], argv[2::2]))


if __name__ == "__main__":
    main(sys.argv[1:])

export type Point = [number, number];

/** CCW convex blank for a planar cutaway. Removing collinear points prevents
 * zero-area spans along straight walls. Caller supplies world coordinates. */
export function footprint(input: Point[]) {
  const sorted = input.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  function half(points: Point[]) {
    const stack: Point[] = [];
    for (const p of points) {
      while (stack.length > 1) {
        const a = stack.at(-2)!,
          b = stack.at(-1)!;
        if ((b[0] - a[0]) * (p[1] - a[1]) > (b[1] - a[1]) * (p[0] - a[0])) break;
        stack.pop();
      }
      stack.push(p);
    }
    return stack.slice(0, -1);
  }
  return [...half(sorted), ...half(sorted.reverse())];
}

export function spanAt(rim: Point[], y: number) {
  let left = Infinity,
    right = -Infinity;
  for (let i = 0; i < rim.length; i++) {
    const [x0, y0] = rim[i],
      [x1, y1] = rim[(i + 1) % rim.length];
    if (y < Math.min(y0, y1) || y > Math.max(y0, y1) || y0 === y1) continue;
    const x = x0 + ((x1 - x0) * (y - y0)) / (y1 - y0);
    left = Math.min(left, x);
    right = Math.max(right, x);
  }
  return [left, right];
}

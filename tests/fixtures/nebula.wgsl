struct Frame {
  clockAndViewport: vec4<f32>, // time, physical width, physical height, intensity
  pointerAndOffset: vec4<f32>, // pointer x/y, pointer influence, reserved
};
@group(0) @binding(0) var<uniform> frame: Frame;

@vertex
fn vertexMain(@builtin(vertex_index) id: u32) -> @builtin(position) vec4<f32> {
  let positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0)
  );
  return vec4<f32>(positions[id], 0.0, 1.0);
}

// Four original hash evaluations in SIMD-style lanes. Same hash equation
// and four sample positions as the v0.1 bilinear value-noise implementation.
fn hash4(i: vec2<f32>) -> vec4<f32> {
  let xs = i.x + vec4<f32>(0.0, 1.0, 0.0, 1.0);
  let ys = i.y + vec4<f32>(0.0, 0.0, 1.0, 1.0);
  var qx = fract(xs * 0.1031);
  var qy = fract(ys * 0.1031);
  var qz = qx;
  let d = qx * (qy + 33.33) + qy * (qz + 33.33) + qz * (qx + 33.33);
  qx += d;
  qy += d;
  qz += d;
  return fract((qx + qy) * qz);
}
fn rnd(p: vec2<f32>) -> f32 {
  // Original hash for pixel-grain parity, evaluated only once per pixel.
  var q = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
  q = q + vec3<f32>(dot(q, q.yzx + vec3<f32>(33.33)));
  return fract((q.x + q.y) * q.z);
}
fn noise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let corners = hash4(i);
  return mix(mix(corners.x, corners.y, u.x), mix(corners.z, corners.w, u.x), u.y);
}
fn cloud(p: vec2<f32>) -> f32 {
  return 0.68 * noise(p) + 0.32 * noise(p * 2.05 + vec2<f32>(3.1, 0.8));
}

// Eight mathematically identical Gaussian fields, batched into two vec4 groups.
// No LUT, approximation, blur, low-resolution pass or texture interpolation.
fn gaussians(p: vec2<f32>, cx: vec4<f32>, cy: vec4<f32>, sx: vec4<f32>, sy: vec4<f32>) -> vec4<f32> {
  let dx = (vec4<f32>(p.x) - cx) / sx;
  let dy = (vec4<f32>(p.y) - cy) / sy;
  return exp(-(dx * dx + dy * dy));
}

@fragment
fn fragmentMain(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = max(frame.clockAndViewport.yz, vec2<f32>(1.0));
  let uv = position.xy / dims;
  let t = frame.clockAndViewport.x;
  let mouse = frame.pointerAndOffset.xy - vec2<f32>(0.5);

  let field = cloud(uv * vec2<f32>(2.4, 2.0) + vec2<f32>(t * 0.068, -t * 0.047));
  let secondary = noise(uv * vec2<f32>(3.1, 2.5) - vec2<f32>(t * 0.035, t * 0.04));
  let warp = vec2<f32>(field - 0.5, secondary - 0.5) * 0.115;
  let p = uv + warp + mouse * 0.018 * frame.pointerAndOffset.z;

  let lights = gaussians(p,
    vec4<f32>(0.015, 0.10, 0.98, 0.91),
    vec4<f32>(0.055, 0.39, 0.10, 0.52),
    vec4<f32>(0.49, 0.38, 0.47, 0.43),
    vec4<f32>(0.60, 0.43, 0.69, 0.50)
  );
  let shadows = gaussians(p,
    vec4<f32>(0.47, 0.38, 0.04, 1.02),
    vec4<f32>(1.10, 0.43, 1.06, 1.03),
    vec4<f32>(0.37, 0.20, 0.42, 0.36),
    vec4<f32>(0.31, 0.50, 0.34, 0.37)
  );
  let glow = lights.x * 0.91 + lights.y * 0.28 + lights.z * 1.04
           + lights.w * 0.40 + shadows.x * 0.61;
  let darkness = shadows.y * 0.89 + shadows.z * 0.68 + shadows.w * 0.92;
  let striation = (field - 0.5) * 0.145 + (secondary - 0.5) * 0.085;
  let amplitude = clamp(glow * (1.0 - darkness * 0.86) + striation + 0.018, 0.0, 1.0);
  var red = mix(vec3<f32>(0.018, 0.002, 0.009), vec3<f32>(0.94, 0.028, 0.154), pow(amplitude, 0.88));
  let magenta = 0.05 * lights.w * amplitude;
  red += vec3<f32>(magenta, 0.0, magenta * 0.32);
  let grain = (rnd(floor(position.xy * 0.73)) - 0.5) * 0.017;
  return vec4<f32>(clamp(red + vec3<f32>(grain), vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}

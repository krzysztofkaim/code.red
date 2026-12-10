struct Frame {
  resolution: vec2<f32>,
  time: f32,
  waves: f32,
};
@group(0) @binding(0) var<uniform> frame: Frame;

@vertex
fn cover(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
  return fullscreen(index);
}

// The height of one wave's crest at x.
fn crest(x: f32, depth: f32) -> f32 {
  let speed = 0.60 - depth * 0.35;
  let long_wave = sin(x * (2.0 + depth * 5.0) + frame.time * speed + depth * 9.0);
  let short_wave = sin(x * 11.0 - frame.time * speed * 2.0 + depth * 4.0);
  return long_wave * 0.050 + short_wave * 0.010;
}

@fragment
fn sea(@builtin(position) position: vec4<f32>) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(position.x / frame.resolution.y, 1.0 - position.y / frame.resolution.y);
  var color = mix(vec3<f32>(0.98, 0.80, 0.62), vec3<f32>(0.36, 0.62, 0.74), uv.y);
  let count = i32(frame.waves);
  for (var i = 0; i < count; i++) {
    let depth = 1.0 - (f32(i) + 1.0) / f32(count);
    let edge = 0.12 + depth * 0.50 + crest(uv.x, depth);
    let water = mix(vec3<f32>(0.03, 0.16, 0.22), vec3<f32>(0.30, 0.58, 0.66), depth);
    let foam = smoothstep(0.012, 0.0, abs(uv.y - edge)) * 0.35;
    let covered = smoothstep(0.002, -0.002, uv.y - edge);
    color = mix(color, water, covered) + foam * (1.0 - depth * 0.6);
  }
  return vec4<f32>(color, 1.0);
}

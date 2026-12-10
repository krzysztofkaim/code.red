// Shared by every shader of the site. What a page does not use is left out of its build.

// Covers the viewport with one triangle.
fn fullscreen(index: u32) -> vec4<f32> {
  let corner = vec2<f32>(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4<f32>(corner * 2.0 - 1.0, 0.0, 1.0);
}

fn hash(point: vec2<f32>) -> f32 {
  return fract(sin(dot(point, vec2<f32>(127.10, 311.70))) * 43758.5453);
}

// Nothing in this example asks for noise, so neither function below reaches the browser.
fn noise(point: vec2<f32>) -> f32 {
  let cell = floor(point);
  let inside = fract(point);
  let smoothed = inside * inside * (3.0 - 2.0 * inside);
  let bottom = mix(hash(cell), hash(cell + vec2<f32>(1.0, 0.0)), smoothed.x);
  let top = mix(hash(cell + vec2<f32>(0.0, 1.0)), hash(cell + vec2<f32>(1.0, 1.0)), smoothed.x);
  return mix(bottom, top, smoothed.y);
}

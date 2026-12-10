/** Draws the sea into the canvas, and only while it runs. */
export async function startSea(canvas, code) {
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('No WebGPU adapter');
  const device = await adapter.requestDevice();
  const context = canvas.getContext('webgpu'), format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format });
  const module = device.createShaderModule({ code });
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module, entryPoint: 'cover' },
    fragment: { module, entryPoint: 'sea', targets: [{ format }] }
  });
  const uniforms = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const bindGroup = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniforms } }] });

  let waves = 4, time = 0, last = 0, request = 0;
  const draw = () => {
    const width = Math.round(canvas.clientWidth * devicePixelRatio), height = Math.round(canvas.clientHeight * devicePixelRatio);
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    device.queue.writeBuffer(uniforms, 0, new Float32Array([width, height, time, waves]));
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
  };
  const frame = now => {
    time += Math.min(now - last, 100) / 1000;
    last = now;
    draw();
    request = requestAnimationFrame(frame);
  };
  new ResizeObserver(() => { if (!request) draw(); }).observe(canvas);
  return {
    waves(count) { waves = count; if (!request) draw(); },
    run(on) {
      cancelAnimationFrame(request);
      request = 0;
      if (on) { last = performance.now(); request = requestAnimationFrame(frame); } else draw();
    }
  };
}

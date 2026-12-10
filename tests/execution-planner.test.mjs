import test from 'node:test';
import assert from 'node:assert/strict';
import {selectExecutor,describeExecutionPlan} from '../src/execution-planner.mjs';

test('execution planner chooses only validated measured implementations', async () => {
  const result=await selectExecutor({input:17,iterations:3,warmup:0,candidates:{
    js:{run:n=>n*2},
    wasm:{run:n=>n*2,available:false},
    wrongGpu:{run:n=>n*3}
  }});
  assert.equal(result.selected,'js');
  assert.equal(result.trials.find(t=>t.name==='wrongGpu').status,'invalid-result');
  assert.equal(result.trials.find(t=>t.name==='wasm'),undefined);
});

test('compiler execution graph distinguishes DOM from explicit WebGPU tasks', () => {
  const plan=describeExecutionPlan({bindings:[{key:'a'}],actions:[{action:'b'}],shaders:{nebula:3}});
  assert.equal(plan.dom.target,'main-thread JS');
  assert.equal(plan.gpu[0].target,'WebGPU WGSL');
  assert.match(plan.compute.target,/JS unless benchmarked/);
});

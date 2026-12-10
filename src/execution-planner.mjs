/**
 * code.red opt-in execution planner.
 * The compiler cannot transcompile arbitrary JS into WASM or WGSL; callers
 * supply semantically equivalent implementations. Selection uses measured
 * end-to-end elapsed times (including async GPU readback), not language labels.
 * Nothing is dispatched to a candidate that fails correctness validation.
 */
const median = numbers => {
  const values=[...numbers].sort((a,b)=>a-b);
  return values.length%2 ? values[Math.floor(values.length/2)] : (values[values.length/2-1]+values[values.length/2])/2;
};
const timing = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const defaultEqual = (left,right) => Object.is(left,right) || JSON.stringify(left)===JSON.stringify(right);

/**
 * @param {{candidates:Record<string,{run:Function,available?:boolean}>,
 * input:any, reference?:string, equals?:Function, iterations?:number, warmup?:number}} options
 */
export async function selectExecutor(options) {
  const {candidates,input,equals=defaultEqual,iterations=7,warmup=2} = options;
  if (!candidates || typeof candidates!=='object') throw TypeError('Missing candidate implementations');
  if (!Number.isInteger(iterations)||iterations<3||iterations>100) throw RangeError('iterations must be 3..100');
  const entries=Object.entries(candidates).filter(([,c])=>c.available!==false);
  if (!entries.length) throw Error('No available execution candidates');
  const referenceName=options.reference ?? entries[0][0];
  const reference=entries.find(([name])=>name===referenceName);
  if (!reference) throw Error('Reference implementation unavailable');
  const expected=await reference[1].run(input);
  const trials=[];
  for (const [name,implementation] of entries) {
    if (typeof implementation.run !== 'function') throw TypeError(`Candidate ${name} must provide run()`);
    const output=await implementation.run(input);
    if (!await equals(output,expected)) {
      trials.push({name,status:'invalid-result',medianMs:null});
      continue;
    }
    for(let j=0;j<warmup;j++)await implementation.run(input);
    const durations=[];
    for(let j=0;j<iterations;j++) {
      const start=timing();
      await implementation.run(input);
      durations.push(timing()-start);
    }
    trials.push({name,status:'valid',medianMs:median(durations),minMs:Math.min(...durations),samples:durations.length});
  }
  const eligible=trials.filter(t=>t.status==='valid').sort((a,b)=>a.medianMs-b.medianMs);
  if (!eligible.length) throw Error('No semantically correct execution candidate');
  return {selected:eligible[0].name, trials, selection:'measured end-to-end median',
    caveat:'Use comparable warmed-up hardware and real inputs; GPU run() must await completion and readback.'};
}

/** Static build graph: direct DOM bindings belong on main, GPU shaders on WebGPU.
 * Other modules remain JS unless explicit validated alternatives are supplied.
 */
export function describeExecutionPlan({bindings=[],shaders={},actions=[]}={}) {
  return {
    dom:{target:'main-thread JS',updates:bindings.length,events:actions.length,reason:'Native DOM ownership'},
    gpu:Object.keys(shaders).map(name=>({name,target:'WebGPU WGSL',reason:'Explicit compiled shader resource'})),
    compute:{target:'JS unless benchmarked alternatives are supplied',candidates:['JS','WASM','WebGPU'],selection:'opt-in measured executor'}
  };
}

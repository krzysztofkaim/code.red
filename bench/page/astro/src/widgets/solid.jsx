import { createSignal } from 'solid-js';

export default function Controls() {
  const [paused, setPaused] = createSignal(false), [waves, setWaves] = createSignal(4), [about, setAbout] = createSignal(false);
  return <>
    <button type="button" aria-pressed={String(paused())} onClick={() => setPaused(!paused())}>{paused() ? 'Play' : 'Pause'}</button>
    <button type="button" aria-label="Fewer waves" onClick={() => setWaves(count => Math.max(1, count - 1))}>−</button>
    <output>{waves()}</output>
    <button type="button" aria-label="More waves" onClick={() => setWaves(count => Math.min(8, count + 1))}>+</button>
    <button type="button" aria-expanded={String(about())} aria-controls="about" onClick={() => setAbout(!about())}>About</button>
    <section id="about" hidden={!about()}><p>Shown on request.</p></section>
  </>;
}

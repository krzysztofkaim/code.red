import { useState } from 'preact/hooks';

export default function Controls() {
  const [paused, setPaused] = useState(false), [waves, setWaves] = useState(4), [about, setAbout] = useState(false);
  return <>
    <button type="button" aria-pressed={paused} onClick={() => setPaused(!paused)}>{paused ? 'Play' : 'Pause'}</button>
    <button type="button" aria-label="Fewer waves" onClick={() => setWaves(count => Math.max(1, count - 1))}>−</button>
    <output>{waves}</output>
    <button type="button" aria-label="More waves" onClick={() => setWaves(count => Math.min(8, count + 1))}>+</button>
    <button type="button" aria-expanded={about} aria-controls="about" onClick={() => setAbout(!about)}>About</button>
    <section id="about" hidden={!about}><p>Shown on request.</p></section>
  </>;
}

<script>
  let paused = $state(false), waves = $state(4), about = $state(false);
</script>

<button type="button" aria-pressed={paused} onclick={() => (paused = !paused)}>{paused ? 'Play' : 'Pause'}</button>
<button type="button" aria-label="Fewer waves" onclick={() => (waves = Math.max(1, waves - 1))}>−</button>
<output>{waves}</output>
<button type="button" aria-label="More waves" onclick={() => (waves = Math.min(8, waves + 1))}>+</button>
<button type="button" aria-expanded={about} aria-controls="about" onclick={() => (about = !about)}>About</button>
<section id="about" hidden={!about}><p>Shown on request.</p></section>

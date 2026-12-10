import { t } from './i18n.js';

const MAX_WAVES = 8;

/** Called once, by the page's generated bootstrap. What it returns are the page's actions. */
export function setup({ get, set, refs, gpuNodes, shaders }) {
  let sea = null;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const pause = paused => {
    set('paused', paused);
    set('pauseLabel', paused ? t('Play') : t('Pause'));
    sea?.run(!paused);
  };
  const waves = count => {
    set('waves', Math.min(MAX_WAVES, Math.max(1, count)));
    sea?.waves(get('waves'));
  };
  if (still) pause(true);

  if (!navigator.gpu) set('noGpu', true);
  else {
    Promise.all([import('./sea.js'), shaders.sea()])
      .then(([{ startSea }, code]) => startSea(gpuNodes.sea, code))
      .then(started => { sea = started; waves(get('waves')); sea.run(!get('paused')); })
      .catch(error => { console.error(error); set('noGpu', true); });
  }

  return {
    togglePause: () => pause(!get('paused')),
    fewer: () => waves(get('waves') - 1),
    more: () => waves(get('waves') + 1),
    async toggleAbout() {
      set('aboutOpen', !get('aboutOpen'));
      if (get('aboutOpen') && !still) (await import('./about.js')).reveal(refs.about);
    }
  };
}

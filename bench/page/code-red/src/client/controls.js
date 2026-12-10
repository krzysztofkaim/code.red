export function setup({ get, set }) {
  return {
    togglePause() { set('paused', !get('paused')); set('pauseLabel', get('paused') ? 'Play' : 'Pause'); },
    fewer: () => set('waves', Math.max(1, get('waves') - 1)),
    more: () => set('waves', Math.min(8, get('waves') + 1)),
    toggleAbout: () => set('aboutOpen', !get('aboutOpen'))
  };
}

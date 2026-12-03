/**
 * Runs `fn` once the page has not scrolled for `quiet` ms. Tearing down a WebGL engine stalls the GPU process
 * (and with it the compositor) for 100+ ms per frame on Mesa: mid-scroll that drops frames, at rest nothing moves.
 * Returns a flush: runs `fn` at once if it is still pending (call it before taking another context).
 */
export function inLull(fn: () => void, quiet = 300): () => void {
  let last = performance.now();
  let done = false;
  const onScroll = () => void (last = performance.now());
  const run = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    removeEventListener("scroll", onScroll);
    fn();
  };
  const check = () => {
    const wait = quiet - (performance.now() - last);
    if (wait > 0) timer = window.setTimeout(check, wait);
    else run();
  };
  addEventListener("scroll", onScroll, { passive: true });
  let timer = window.setTimeout(check, quiet);
  return run;
}

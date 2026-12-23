import { useEffect, useRef, useState, type AnchorHTMLAttributes, type MouseEvent } from "react";

export function navigate(path: string) {
  history.pushState(null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
  scrollTo(0, 0);
}

export function usePath() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const onPop = () => setPath(location.pathname);
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  return path;
}

export function Link({ href, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const onClick = (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(href);
  };
  return <a {...props} href={href} onClick={onClick} />;
}

/**
 * Calls back with the ids of changed runs, at most every 300 ms, or with null when changes may have been
 * missed. Only a visible tab keeps a stream: over HTTP/1.1 a browser allows about six connections per host,
 * and background or cached pages holding one each would block every other request.
 */
export function useLive(onRuns: (ids: Set<string> | null) => void) {
  const [connected, setConnected] = useState(false);
  const callback = useRef(onRuns);
  callback.current = onRuns;
  useEffect(() => {
    let source: EventSource | undefined;
    let ids = new Set<string>();
    let timer: number | undefined;
    let opened = false;

    const close = () => {
      source?.close();
      source = undefined;
      setConnected(false);
    };
    const open = () => {
      if (source || document.visibilityState === "hidden") return;
      source = new EventSource("/v1/events");
      source.onopen = () => {
        setConnected(true);
        if (opened) callback.current(null);
        opened = true;
      };
      source.onerror = () => setConnected(false);
      source.addEventListener("run", (e) => {
        ids.add((JSON.parse((e as MessageEvent<string>).data) as { id: string }).id);
        timer ??= window.setTimeout(() => {
          timer = undefined;
          const batch = ids;
          ids = new Set();
          callback.current(batch);
        }, 300);
      });
    };
    const onVisibility = () => (document.visibilityState === "hidden" ? close() : open());

    open();
    document.addEventListener("visibilitychange", onVisibility);
    addEventListener("pagehide", close);
    addEventListener("pageshow", open);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      removeEventListener("pagehide", close);
      removeEventListener("pageshow", open);
      source?.close();
      clearTimeout(timer);
    };
  }, []);
  return connected;
}

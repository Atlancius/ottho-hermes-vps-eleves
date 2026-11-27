// Transitions de page : View Transitions API quand elle existe (fondu croisé court), sinon simple navigation
// (la page entrante a sa propre animation CSS). Respecte « réduire les animations ».

import { useCallback } from "react";
import { flushSync } from "react-dom";
import { useNavigate, type NavigateOptions } from "react-router-dom";

type DocVT = Document & { startViewTransition?: (cb: () => void) => unknown };

export function useTransitionNavigate() {
  const navigate = useNavigate();
  return useCallback(
    (to: string, opts?: NavigateOptions) => {
      const d = document as DocVT;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!d.startViewTransition || reduced) {
        navigate(to, opts);
        return;
      }
      d.startViewTransition(() => {
        flushSync(() => navigate(to, opts));
      });
    },
    [navigate],
  );
}

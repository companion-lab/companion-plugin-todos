// Portal into document.body for the board's overlays (the drag ghost and
// the card editor). The host shares only react-dom/client, whose React 19
// entry no longer carries createPortal — but its renderer still mounts
// portal elements, recognizing them by the shared react.portal symbol, so
// this rebuilds exactly the element react-dom's own createPortal would hand
// it (same approach as the calendar plugin's vendor/react-dom-compat.js).

import type { ReactNode } from "react";

const REACT_PORTAL_TYPE = Symbol.for("react.portal");

export function createPortal(children: ReactNode, container: Element): ReactNode {
  if (!container || container.nodeType !== 1) {
    throw new Error("Target container is not a DOM element.");
  }
  return {
    $$typeof: REACT_PORTAL_TYPE,
    key: null,
    children,
    containerInfo: container,
    implementation: null,
  } as unknown as ReactNode;
}

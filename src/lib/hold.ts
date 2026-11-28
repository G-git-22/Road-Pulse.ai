import { useRef, useState } from 'react';

/**
 * Live lists re-sort every second, which makes rows jump under the pointer.
 * While the pointer is over the list, keep showing the same rows in the same order.
 */
export function useHold<T>(rows: T[]) {
  const [hold, setHold] = useState(false);
  const snap = useRef(rows);
  if (!hold) snap.current = rows;
  return {
    rows: snap.current,
    hold,
    bind: { onPointerEnter: () => setHold(true), onPointerLeave: () => setHold(false) },
  };
}

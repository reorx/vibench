import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';

/** As much of a text as there is room for; more fades out. of: what it shows, measured again when that changes. */
export function Beginning({ className, of, children }: { className: string; of: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const shown = box.current!;
    const measure = () => setMore(shown.scrollHeight > shown.clientHeight + 4);
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(shown);
    return () => resized.disconnect();
  }, [of]);
  return (
    <div ref={box} className={`au-start ${className}${more ? ' more' : ''}`}>
      {children}
    </div>
  );
}

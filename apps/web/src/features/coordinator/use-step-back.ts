import { useLayoutEffect, useRef } from 'react';
import { NavigationType, useLocation, useNavigate, useNavigationType } from 'react-router';
import { useStable } from './stable.ts';

// What is a step of the browser's history on a phone (a surface over the work page, marking, 「电脑宽度」) is closed by
// going back. It stays drawn until the browser has, and a second press on it must not take the entry below away too.

/** By then the browser went back, or something in a frame took the step: a page without the marking script. */
const TAKEN_MS = 1000;

/** Goes back so many steps, once: false while the entry shown is being left already, for a second at most. */
export function useStepBack(): (steps: number) => boolean {
  const { key } = useLocation();
  const type = useNavigationType();
  const navigate = useNavigate();
  const left = useRef<{ at: number; more: number } | null>(null);
  const leave = (steps: number) => {
    // Between our own entries there may be some of a page shown, which it only tells of as it is gone back onto one
    // (features/files/markable.ts): then by one at a time, or as many too few would be left.
    const by = document.querySelector('iframe') ? 1 : steps;
    left.current = { at: Date.now(), more: steps - by };
    void navigate(-by);
  };
  useLayoutEffect(() => {
    const more = left.current?.more ?? 0;
    left.current = null;
    if (more > 0 && type === NavigationType.Pop) leave(more);
  }, [key]);
  return useStable((steps) => {
    if (left.current && Date.now() - left.current.at < TAKEN_MS) return false;
    leave(steps);
    return true;
  });
}

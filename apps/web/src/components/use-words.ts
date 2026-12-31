import { useRef, useState } from 'react';

/** What is typed in a search, and the words that filter: an input method's letters are not words yet. */
export function useWords() {
  const [text, setText] = useState('');
  const [words, setWords] = useState('');
  const composes = useRef(false);
  return {
    text,
    words,
    input: {
      onChange: (event: { target: HTMLInputElement }) => {
        setText(event.target.value);
        if (!composes.current) setWords(event.target.value);
      },
      onCompositionStart: () => {
        composes.current = true;
      },
      onCompositionEnd: (event: { currentTarget: HTMLInputElement }) => {
        composes.current = false;
        setWords(event.currentTarget.value);
      },
    },
  };
}

import { useCallback, useEffect, useRef, useState } from "react";
import { nativeApi } from "../services/native";
import type { SceneMedia } from "../types";

export interface SceneApi {
  imageUrl: string | null;
  hasAudio: boolean;
  playing: boolean;
  play: () => void;
}

/** Picture and sound saved with a word. They work without the movie file. */
export function useScene(entryId: number | null): SceneApi {
  const [loaded, setLoaded] = useState<{ id: number; media: SceneMedia } | null>(null);
  const [playing, setPlaying] = useState(false);
  const contextRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);

  const stop = useCallback(() => {
    const source = sourceRef.current;
    sourceRef.current = null;
    source?.stop();
    setPlaying(false);
  }, []);

  useEffect(() => {
    if (entryId == null) return;
    let current = true;
    nativeApi
      .vocabularyScene(entryId)
      .then((media) => current && setLoaded({ id: entryId, media }))
      .catch(() => undefined);
    return () => {
      current = false;
      stop();
    };
  }, [entryId, stop]);

  useEffect(() => () => void contextRef.current?.close(), []);

  const media = loaded?.id === entryId ? loaded?.media : null;
  const audio = media?.audio ?? null;
  const play = useCallback(async () => {
    if (!audio) return;
    stop();
    const context = (contextRef.current ??= new AudioContext());
    void context.resume();
    const source = context.createBufferSource();
    sourceRef.current = source;
    setPlaying(true);
    try {
      const bytes = Uint8Array.from(atob(audio), (character) => character.charCodeAt(0));
      source.buffer = await context.decodeAudioData(bytes.buffer);
      // Another word, or another click, came first.
      if (sourceRef.current !== source) return;
      source.connect(context.destination);
      source.onended = () => {
        if (sourceRef.current === source) stop();
      };
      source.start();
    } catch {
      if (sourceRef.current === source) {
        sourceRef.current = null;
        setPlaying(false);
      }
    }
  }, [audio, stop]);

  return {
    imageUrl: media?.image ? `data:image/jpeg;base64,${media.image}` : null,
    hasAudio: audio != null,
    playing,
    play: useCallback(() => void play(), [play]),
  };
}

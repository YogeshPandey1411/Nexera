import { useState, useEffect, useCallback, useRef } from "react";
import { useMutation } from "convex/react";
import { api } from "@repo/backend/convex/_generated/api";
import type { Id } from "@repo/backend/convex/_generated/dataModel";

export function useVapi(
  conversationId?: string,
  _chatHistory: any[] = [],
  onTranscript?: (text: string) => void
) {
  const [isConnecting, setIsConnecting] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const createMessage = useMutation(api.messages.create);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const playChime = () => {
    try {
      const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1760, ctx.currentTime + 0.1);

      gainNode.gain.setValueAtTime(0, ctx.currentTime);
      gainNode.gain.linearRampToValueAtTime(0.1, ctx.currentTime + 0.05);
      gainNode.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);

      osc.connect(gainNode);
      gainNode.connect(ctx.destination);

      osc.start();
      osc.stop(ctx.currentTime + 0.5);
    } catch {
      console.warn("AudioContext not supported or blocked");
    }
  };

  useEffect(() => {
    return () => {
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      recorderRef.current = null;
      streamRef.current = null;
    };
  }, []);

  const toggleCall = useCallback(async () => {
    if (isConnected) {
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
      setIsConnected(false);
      setIsSpeaking(false);
      return;
    }

    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("Microphone recording is not supported in this browser.");
      return;
    }

    setIsConnecting(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : "";
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        recorderRef.current = null;
        setIsConnected(false);
        setIsSpeaking(false);

        const audioBlob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        chunksRef.current = [];
        if (audioBlob.size === 0) return;

        setIsConnecting(true);
        try {
          const form = new FormData();
          form.append("audio", audioBlob, "voice.webm");
          const res = await fetch("/api/gemini-voice", { method: "POST", body: form });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data?.error || `Voice transcription failed (${res.status})`);
          }

          const transcript = String(data?.text ?? "").trim();
          if (transcript) {
            if (onTranscript) {
              onTranscript(transcript);
            } else if (conversationId) {
              await createMessage({
                conversationID: conversationId as Id<"conversations">,
                content: transcript,
                role: "assistant",
              });
            }
          }
        } catch (err: any) {
          console.error("Gemini Voice Error:", err);
          setError(err?.message || "Failed to transcribe voice input");
        } finally {
          setIsConnecting(false);
        }
      };

      recorder.start();
      playChime();
      setIsConnecting(false);
      setIsConnected(true);
      setIsSpeaking(true);
    } catch (e: any) {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      console.error("Microphone Error:", e);
      setError(e?.message || "Could not access microphone");
      setIsConnecting(false);
      setIsConnected(false);
      setIsSpeaking(false);
    }
  }, [isConnected, conversationId, createMessage, onTranscript]);

  return {
    isConnecting,
    isConnected,
    isSpeaking,
    error,
    toggleCall,
  };
}

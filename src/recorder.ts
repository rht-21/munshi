import { spawn } from "node:child_process";
import type { Config } from "./config.ts";
import type { Log } from "./log.ts";

export type Recording = { stop(): Promise<void> };

const STOP_GRACE_MS = 15_000;

function ffmpegArgs(
  outPath: string,
  video: Config["video"],
  display: string,
): string[] {
  return [
    "-y",
    "-loglevel",
    "warning",
    "-thread_queue_size",
    "1024",
    "-f",
    "x11grab",
    "-draw_mouse",
    "0",
    "-video_size",
    `${video.width}x${video.height}`,
    "-framerate",
    String(video.fps),
    "-i",
    display,
    "-thread_queue_size",
    "1024",
    "-f",
    "pulse",
    "-i",
    "munshi.monitor",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "28",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    // Fragmented MP4 stays playable if the container dies mid-meeting.
    "-movflags",
    "+frag_keyframe+empty_moov",
    outPath,
  ];
}

/** Records the Xvfb display and the PulseAudio sink Chromium plays into. */
export function startRecording(
  outPath: string,
  video: Config["video"],
  log: Log,
): Recording {
  const display = process.env.DISPLAY ?? ":99";
  const child = spawn("ffmpeg", ffmpegArgs(outPath, video, display), {
    stdio: ["pipe", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on(
    "data",
    (chunk) => (stderr = (stderr + String(chunk)).slice(-4000)),
  );
  const exited = new Promise<number | null>((resolve) => {
    child.on("error", (err) => {
      log("error", "ffmpeg could not start", { error: err.message });
      resolve(null);
    });
    child.on("close", (code) => resolve(code));
  });
  void exited.then((code) => {
    if (code !== 0)
      log("error", "ffmpeg exited with an error", { code, stderr });
  });

  return {
    async stop() {
      if (child.exitCode === null && child.stdin.writable) child.stdin.end("q");
      const timer = setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS);
      await exited;
      clearTimeout(timer);
    },
  };
}

import { spawn } from "node:child_process";
import type { Config } from "./config.ts";
import type { Log } from "./log.ts";

/** stop() resolves to null when ffmpeg finished cleanly, otherwise to what went wrong. */
export type Recording = { stop(): Promise<string | null> };

const STOP_GRACE_MS = 15_000;
// Must match the Xvfb screen in docker/entrypoint.sh.
const SCREEN = "1920x1080";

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
    SCREEN,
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
    // The whole screen is captured and scaled, so it does not matter how Chromium sizes its window.
    "-vf",
    `scale=${video.width}:${video.height}`,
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
  // ffmpeg may already be gone when "q" is written; its exit code reports that, not an EPIPE crash.
  child.stdin.on("error", () => undefined);
  let stopping = false;
  const failure = new Promise<string | null>((resolve) => {
    child.on("error", (err) =>
      resolve(`ffmpeg could not start: ${err.message}`),
    );
    child.on("close", (code, signal) => {
      // ffmpeg exits 255 when stopped with "q" while an input is still live.
      if (code === 0 || (stopping && code === 255)) resolve(null);
      else
        resolve(
          `ffmpeg exited with ${signal ?? `code ${code}`}: ${stderr.trim().slice(-500)}`,
        );
    });
  });
  void failure.then((error) => {
    if (error !== null) log("error", "Recording failed", { error });
  });

  return {
    async stop() {
      stopping = true;
      if (child.exitCode === null) child.stdin.end("q");
      const timer = setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS);
      const error = await failure;
      clearTimeout(timer);
      return error;
    },
  };
}

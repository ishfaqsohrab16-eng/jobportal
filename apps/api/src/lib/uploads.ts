import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import multer from "multer";
import { RESUME_MAX_BYTES } from "@digibizz/jobs-shared";
import { config } from "../config";
import type { NextFunction, Response } from "express";
import { badRequest, notFound } from "./http";

export const RESUME_DIR = path.join(config.uploadDir, "resumes");

export function ensureUploadDirs() {
  for (const dir of [RESUME_DIR]) fs.mkdirSync(dir, { recursive: true });
}

const RESUME_TYPES: Record<string, string> = {
  "application/pdf": ".pdf",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
};

function uploader(dir: string, types: Record<string, string>, maxBytes: number, label: string) {
  return multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, dir),
      filename: (_req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(8).toString("hex")}${types[file.mimetype]}`),
    }),
    limits: { fileSize: maxBytes, files: 1 },
    fileFilter: (_req, file, cb) => {
      if (types[file.mimetype]) cb(null, true);
      else cb(badRequest(`${label} must be one of: ${Object.values(types).join(", ")}`));
    },
  });
}

export const resumeUpload = uploader(RESUME_DIR, RESUME_TYPES, RESUME_MAX_BYTES, "Resume").single("resume");

/** Who fetched a stored file, for the access log line. */
export interface FileAccess {
  /** admin | shared-link | candidate | zip */
  via: string;
  /** Admin/candidate email, or the first characters of a share token. */
  by: string;
  ip: string | undefined;
  applicationId?: string;
}

/**
 * One line per served file, with the file name exactly as it is stored on disk,
 * e.g. `[file] resume served stored=1733312345-ab12cd34ef56ab78.pdf ...`.
 */
export function logFileAccess(a: FileAccess & { storedName: string; dir: string; mode: string; ok: boolean; originalName?: string }) {
  const stored = path.basename(a.storedName);
  const parts = [
    `[file] resume ${a.ok ? "served" : "MISSING"}`,
    `stored=${stored}`,
    `path=${path.join(a.dir, stored)}`,
    a.originalName ? `uploaded_as=${JSON.stringify(a.originalName)}` : "",
    `mode=${a.mode}`,
    `via=${a.via}`,
    `by=${a.by}`,
    a.applicationId ? `application=${a.applicationId}` : "",
    `ip=${a.ip ?? "-"}`,
    `at=${new Date().toISOString()}`,
  ];
  console.log(parts.filter(Boolean).join(" "));
}

/** Stream a stored file as a download; a missing file is a 404, not a 500. */
export function sendStoredFile(
  res: Response,
  next: NextFunction,
  dir: string,
  storedName: string,
  downloadName: string,
  access?: FileAccess & { originalName?: string },
) {
  // The path is built from our own stored name, so dot-folders in UPLOAD_DIR (e.g. ./.data) are fine.
  res.download(path.join(dir, path.basename(storedName)), downloadName, { dotfiles: "allow" }, (err) => {
    if (access) logFileAccess({ ...access, storedName, dir, mode: "download", ok: !err });
    if (!err) return;
    if (res.headersSent) return;
    next((err as { status?: number }).status === 404 ? notFound("File") : err);
  });
}

export function removeFile(dir: string, storedName: string | null | undefined) {
  if (!storedName) return;
  fs.promises.unlink(path.join(dir, path.basename(storedName))).catch(() => undefined);
}

/** Stream a stored file for viewing in the browser (e.g. a PDF in an iframe). */
export function sendStoredFileInline(
  res: Response,
  next: NextFunction,
  dir: string,
  storedName: string,
  fileName: string,
  mimeType: string,
  access?: FileAccess & { originalName?: string },
) {
  res.setHeader("Content-Type", mimeType);
  res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`);
  res.sendFile(path.join(dir, path.basename(storedName)), { dotfiles: "allow" }, (err) => {
    if (access) logFileAccess({ ...access, storedName, dir, mode: "view", ok: !err });
    if (!err || res.headersSent) return;
    next((err as { status?: number }).status === 404 ? notFound("File") : err);
  });
}

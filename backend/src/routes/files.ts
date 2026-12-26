import express, { Router, type Response } from "express";
import type { File as FileRow } from "../../../shared/api.ts";
import { HttpError, idOf } from "../http.ts";
import { File } from "../models.ts";
import { keepUpload, MAX_UPLOAD, readFile } from "../services/files.ts";

/** Only pictures, sound, video and PDF open inside the browser. Everything else is saved, so that nothing in it can run here. */
export function sendFile(res: Response, { name, mime, data }: { name: string; mime: string; data: Buffer }) {
  const opens = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|3gpp)|audio\/[\w.-]+|application\/pdf)(;|$)/.test(mime);
  res.setHeader("content-type", opens ? mime : "application/octet-stream");
  res.setHeader("content-disposition", `${opens ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name || "file")}`);
  // A browser's own PDF reader does not open inside a sandbox.
  if (mime !== "application/pdf") res.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  res.setHeader("cache-control", "private, max-age=86400");
  res.end(data);
}

/** Files of the team: pictures for templates and campaigns, and what they send in a chat. */
export const uploadRoutes = Router();

uploadRoutes.post("/", express.raw({ type: () => true, limit: MAX_UPLOAD + 1024 }), async (req, res) => {
  const name = String(req.query.name ?? "");
  const file = await keepUpload(name, req.get("content-type") ?? "", Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
  res.status(201).json({ id: String(file._id), name: file.name, mime: file.mime } satisfies FileRow);
});

uploadRoutes.get("/:id", async (req, res) => {
  const id = idOf(req);
  if (!(await File.exists({ _id: id, shared: true }))) throw new HttpError(404, "Not found.");
  sendFile(res, await readFile(id));
});

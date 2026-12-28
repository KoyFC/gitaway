import type { Request, Response } from "express";
import { handleServiceError, parseRepoId } from "#contexts/repos/application/repo.controller.js";
import { MAX_FILES } from "#contexts/repos/application/repo.service.js";
import type { RepoWriteService } from "#contexts/repos/application/repo-write.service.js";
import { RepoReadOnlyError, RepoWriteError } from "#contexts/repos/domain/repo.errors.js";
import { getDevice } from "#middlewares/auth.middleware.js";
import { HttpError } from "#utils/http-error.js";

const VERSION_REGEX = /^[0-9a-f]{16}$/;
// Snapshots and operation ids
const HEX_32_REGEX = /^[0-9a-f]{32}$/;
const MAX_MESSAGE_BYTES = 4096;
// Any control character but the line feed
const CONTROL_REGEX = /[^\P{Cc}\n]/u;

export class RepoWriteController {
  // The answers that have not left yet
  private unanswered = new Set<Promise<void>>();

  constructor(private repoWriteService: RepoWriteService) {}

  // Ends once the answers of the requests about commits are sent
  async answered(): Promise<void> {
    while (this.unanswered.size > 0) {
      await Promise.all(this.unanswered);
    }
  }

  async previewCommit(req: Request, res: Response) {
    this.track(res);
    const repo = parseRepoId(req.query.repo);
    const snapshot = parseSnapshot(req.query.snapshot);

    try {
      res.json(await this.repoWriteService.previewCommit(repo, snapshot, getDevice(res)));
    } catch (error) {
      handleWriteError(error, res);
    }
  }

  async commit(req: Request, res: Response) {
    this.track(res);
    const repo = parseRepoId(req.body.repo);
    const snapshot = parseSnapshot(req.body.snapshot);
    const files = parseFiles(req.body.files);
    const message = parseMessage(req.body.message);
    const operation = parseOperation(req.body.operation);

    try {
      const hash = await this.repoWriteService.commit(repo, { snapshot, files, message, operation }, getDevice(res));
      res.status(201).json({ hash });
    } catch (error) {
      handleWriteError(error, res);
    }
  }

  async cancelCommit(req: Request, res: Response) {
    this.track(res);
    const repo = parseRepoId(req.body.repo);
    const operation = parseOperation(req.body.operation);

    try {
      res.json(await this.repoWriteService.cancelCommit(repo, operation, getDevice(res)));
    } catch (error) {
      handleWriteError(error, res);
    }
  }

  private track(res: Response): void {
    // Also when the client leaves before
    const sent = new Promise<void>((resolve) => res.once("close", () => resolve()));
    this.unanswered.add(sent);
    void sent.then(() => this.unanswered.delete(sent));
  }
}

function parseSnapshot(value: unknown): string {
  if (typeof value !== "string" || !HEX_32_REGEX.test(value)) {
    throw new HttpError(400, "snapshot must be a snapshot from /api/status");
  }
  return value;
}

function parseOperation(value: unknown): string {
  if (typeof value !== "string" || !HEX_32_REGEX.test(value)) {
    throw new HttpError(400, "operation must be 32 hexadecimal characters");
  }
  return value;
}

function parseMessage(value: unknown): string {
  if (typeof value !== "string" || Buffer.byteLength(value) > MAX_MESSAGE_BYTES || CONTROL_REGEX.test(value)) {
    throw new HttpError(400, `message must be text of up to ${MAX_MESSAGE_BYTES} bytes without control characters`);
  }
  return value;
}

function parseFiles(value: unknown): string[] {
  if (
    !Array.isArray(value) || value.length === 0 || value.length > MAX_FILES || new Set(value).size !== value.length
    || !value.every((version) => typeof version === "string" && VERSION_REGEX.test(version))
  ) {
    throw new HttpError(400, `files must be 1 to ${MAX_FILES} different versions from /api/status`);
  }
  return value;
}

function handleWriteError(error: unknown, res: Response): void {
  if (error instanceof RepoWriteError) {
    res.status(409).json({ message: error.message, code: error.code });
    return;
  }
  if (error instanceof RepoReadOnlyError) {
    res.status(403).json({ message: error.message, code: "read-only" });
    return;
  }
  handleServiceError(error, res);
}

import crypto from "node:crypto";
import path from "node:path";
import { Router } from "express";
import { z } from "zod";
import {
  announcementSchema,
  apiKeyCreateSchema,
  type ApplicationFacets,
  applicationStatusSchema,
  deleteOpportunitySchema,
  type DeleteOpportunityResult,
  OPPORTUNITY_STATUSES,
  OPPORTUNITY_TYPES,
  opportunitySchema,
  type AdminOverview,
  type ApplicationStatus,
  type OpportunityType,
} from "@digibizz/jobs-shared";
import { currentUser, requireAuth, requireRole } from "../lib/auth";
import { badRequest, body, conflict, escapeRegex, notFound, objectIdParam, query } from "../lib/http";
import { removeFile, RESUME_DIR, sendStoredFile } from "../lib/uploads";
import { AnnouncementModel, ApiKeyModel, refreshShareLink, ApiUsageModel, ApplicationModel, OpportunityModel, UserModel, type OpportunityDoc, type UserDoc } from "../models";
import { toAnnouncementDTO, toApiKeyDTO, toApplicationDTO, toOpportunityDTO, toUserDTO } from "../serializers";
import { sendApplicationStatusEmail } from "../services/email";
import { hashApiKey } from "../partner/auth";
import { inputToDoc, searchFilter, startOfTodayUTC, uniqueSlug } from "../services/opportunities";
import {
  applicationFilterSchema,
  applicationSort,
  buildApplicationFilter,
  buildCandidateFilter,
  candidateFilterSchema,
  EXPORT_MAX_ROWS,
  findForExport,
  sendCandidatesSheet,
  sendResumeZip,
  sendSpreadsheet,
  sortByName,
} from "../services/applicationExport";
import { config } from "../config";

export const adminRouter = Router();
adminRouter.use(requireAuth, requireRole("admin"));

const page = z.coerce.number().int().min(1).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(20);
const paginate = <T>(items: T[], p: number, l: number, total: number) => ({
  items,
  page: p,
  limit: l,
  total,
  totalPages: Math.max(1, Math.ceil(total / l)),
});

/* -------------------------------------------------------------- overview */

adminRouter.get("/overview", async (_req, res) => {
  const today = startOfTodayUTC();
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);
  const monthAgo = new Date(Date.now() - 30 * 86_400_000);
  const [byTypeStatus, closing, appsTotal, apps7, byStatus, bySource, candidates, usage, daily, recent] = await Promise.all([
    OpportunityModel.aggregate<{ _id: { type: OpportunityType; status: string }; n: number }>([
      { $group: { _id: { type: "$type", status: "$status" }, n: { $sum: 1 } } },
    ]),
    OpportunityModel.countDocuments({ status: "open", deadline: { $gte: today, $lte: new Date(today.getTime() + 7 * 86_400_000) } }),
    ApplicationModel.countDocuments(),
    ApplicationModel.countDocuments({ createdAt: { $gte: weekAgo } }),
    ApplicationModel.aggregate<{ _id: ApplicationStatus; n: number }>([{ $group: { _id: "$status", n: { $sum: 1 } } }]),
    ApplicationModel.aggregate<{ _id: string; n: number }>([
      { $group: { _id: "$source", n: { $sum: 1 } } },
      { $sort: { n: -1 } },
      { $limit: 6 },
    ]),
    UserModel.countDocuments({ role: "candidate" }),
    ApiUsageModel.aggregate<{ n: number }>([
      { $match: { day: { $gte: monthAgo.toISOString().slice(0, 10) } } },
      { $group: { _id: null, n: { $sum: "$count" } } },
    ]),
    ApplicationModel.aggregate<{ _id: string; n: number }>([
      { $match: { createdAt: { $gte: new Date(today.getTime() - 13 * 86_400_000) } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, n: { $sum: 1 } } },
    ]),
    ApplicationModel.find().sort({ createdAt: -1 }).limit(8).populate("opportunity").populate("user"),
  ]);

  const byType = Object.fromEntries(OPPORTUNITY_TYPES.map((t) => [t, 0])) as Record<OpportunityType, number>;
  let open = 0;
  let draft = 0;
  let total = 0;
  for (const row of byTypeStatus) {
    total += row.n;
    if (row._id.status === "open") {
      open += row.n;
      byType[row._id.type] += row.n;
    }
    if (row._id.status === "draft") draft += row.n;
  }
  const dailyMap = new Map(daily.map((d) => [d._id, d.n]));
  const overview: AdminOverview = {
    opportunities: { total, open, draft, closingThisWeek: closing, byType },
    applications: {
      total: appsTotal,
      last7Days: apps7,
      byStatus: Object.fromEntries(byStatus.map((r) => [r._id, r.n])),
      bySource: bySource.map((r) => ({ source: r._id, count: r.n })),
    },
    candidates,
    partnerRequests30d: usage[0]?.n ?? 0,
    daily: Array.from({ length: 14 }, (_, i) => {
      const date = new Date(today.getTime() - (13 - i) * 86_400_000).toISOString().slice(0, 10);
      return { date, applications: dailyMap.get(date) ?? 0 };
    }),
    recent: recent.map((a) => toApplicationDTO(a, { withCandidate: true })),
  };
  res.json(overview);
});

/* --------------------------------------------------------- opportunities */

const adminOppQuery = z.object({
  q: z.string().trim().max(100).optional(),
  type: z.enum(OPPORTUNITY_TYPES).optional(),
  status: z.enum(OPPORTUNITY_STATUSES).optional(),
  page,
  limit,
});

adminRouter.get("/opportunities", async (req, res) => {
  const q = query(req, adminOppQuery);
  const filter = {
    ...searchFilter(q.q),
    ...(q.type ? { type: q.type } : {}),
    ...(q.status ? { status: q.status } : {}),
  };
  const [docs, total] = await Promise.all([
    OpportunityModel.find(filter).sort({ updatedAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit),
    OpportunityModel.countDocuments(filter),
  ]);
  res.json(paginate(docs.map((d) => toOpportunityDTO(d)), q.page, q.limit, total));
});

adminRouter.get("/opportunities/:id", async (req, res) => {
  const doc = await OpportunityModel.findById(objectIdParam(req));
  if (!doc) throw notFound("Opportunity");
  res.json(toOpportunityDTO(doc));
});

adminRouter.post("/opportunities", async (req, res) => {
  const input = body(req, opportunitySchema);
  const doc = await OpportunityModel.create({
    ...inputToDoc(input),
    slug: await uniqueSlug(OpportunityModel, input.title),
    publishedAt: input.status === "open" ? new Date() : null,
    createdBy: currentUser(req)._id,
  });
  res.status(201).json(toOpportunityDTO(doc));
});

adminRouter.put("/opportunities/:id", async (req, res) => {
  const input = body(req, opportunitySchema);
  const doc = await OpportunityModel.findById(objectIdParam(req));
  if (!doc) throw notFound("Opportunity");
  doc.set(inputToDoc(input));
  if (input.status === "open" && !doc.publishedAt) doc.publishedAt = new Date();
  await doc.save();
  res.json(toOpportunityDTO(doc));
});

adminRouter.patch("/opportunities/:id/status", async (req, res) => {
  const { status } = body(req, z.object({ status: z.enum(OPPORTUNITY_STATUSES) }));
  const doc = await OpportunityModel.findById(objectIdParam(req));
  if (!doc) throw notFound("Opportunity");
  doc.status = status;
  if (status === "open" && !doc.publishedAt) doc.publishedAt = new Date();
  await doc.save();
  res.json(toOpportunityDTO(doc));
});

adminRouter.post("/opportunities/:id/duplicate", async (req, res) => {
  const src = await OpportunityModel.findById(objectIdParam(req)).lean();
  if (!src) throw notFound("Opportunity");
  const { _id, slug: _s, createdAt: _c, updatedAt: _u, ...rest } = src as typeof src & { createdAt: Date; updatedAt: Date };
  const doc = await OpportunityModel.create({
    ...rest,
    title: `${src.title} (copy)`,
    slug: await uniqueSlug(OpportunityModel, src.title),
    status: "draft",
    featured: false,
    views: 0,
    applicationsCount: 0,
    publishedAt: null,
    createdBy: currentUser(req)._id,
  });
  res.status(201).json(toOpportunityDTO(doc));
});

/**
 * Delete an opportunity. When it has applications the caller must opt in with
 * `deleteApplications` and retype the exact title, because this also removes
 * every candidate's application and their submitted resume copies.
 */
adminRouter.delete("/opportunities/:id", async (req, res) => {
  const id = objectIdParam(req);
  const input = body(req, deleteOpportunitySchema.partial({ confirmTitle: true }));
  const doc = await OpportunityModel.findById(id);
  if (!doc) throw notFound("Opportunity");

  const applications = await ApplicationModel.countDocuments({ opportunity: id });
  if (applications > 0) {
    if (!input.deleteApplications) {
      throw conflict(
        `This has ${applications} application${applications === 1 ? "" : "s"}. Close it instead, or confirm deleting the applications too.`,
      );
    }
    if ((input.confirmTitle ?? "").trim() !== doc.title.trim()) {
      throw badRequest("The title you typed does not match", { confirmTitle: "Type the title exactly as shown" });
    }
  }

  // Remove resume copies that belong only to these applications; a candidate's
  // own profile resume (same stored file) is kept.
  const docs = await ApplicationModel.find({ opportunity: id }).select("resume user");
  for (const a of docs) {
    const stored = a.resume?.storedName;
    if (!stored) continue;
    const [usedElsewhere, onProfile] = await Promise.all([
      ApplicationModel.exists({ "resume.storedName": stored, opportunity: { $ne: id } }),
      UserModel.exists({ "resume.storedName": stored }),
    ]);
    if (!usedElsewhere && !onProfile) removeFile(RESUME_DIR, stored);
  }

  const deleted = await ApplicationModel.deleteMany({ opportunity: id });
  await UserModel.updateMany({ saved: id }, { $pull: { saved: id } });
  await OpportunityModel.deleteOne({ _id: id });

  const result: DeleteOpportunityResult = { deletedApplications: deleted.deletedCount ?? 0 };
  res.json(result);
});

/* ---------------------------------------------------------- applications */

const appQuery = applicationFilterSchema.extend({ page, limit });

adminRouter.get("/applications", async (req, res) => {
  const q = query(req, appQuery);
  const filter = await buildApplicationFilter(q);
  if (!filter) {
    res.json(paginate([], q.page, q.limit, 0));
    return;
  }
  const find = () => ApplicationModel.find(filter).populate("opportunity").populate("user");
  const [docs, total] = await Promise.all([
    q.sort === "name"
      ? // Name lives on the user, so sort the (capped) match set in memory, then page.
        find()
          .limit(EXPORT_MAX_ROWS)
          .then((all) => sortByName(all).slice((q.page - 1) * q.limit, q.page * q.limit))
      : find()
          .sort(applicationSort(q.sort))
          .skip((q.page - 1) * q.limit)
          .limit(q.limit),
    ApplicationModel.countDocuments(filter),
  ]);
  await Promise.all(docs.map((a) => refreshShareLink(a)));
  res.json(paginate(docs.map((a) => toApplicationDTO(a, { withCandidate: true })), q.page, q.limit, total));
});

/** Values for the filter dropdowns: every source and city seen, plus the opportunities that have applications. */
adminRouter.get("/applications/facets", async (_req, res) => {
  const [sources, appCities, userCities, oppIds] = await Promise.all([
    ApplicationModel.distinct("source"),
    ApplicationModel.distinct("city"),
    UserModel.distinct("city", { role: "candidate" }),
    ApplicationModel.distinct("opportunity"),
  ]);
  const opps = await OpportunityModel.find({ _id: { $in: oppIds } })
    .select("title type status applicationsCount")
    .sort({ updatedAt: -1 });
  const facets: ApplicationFacets = {
    sources: (sources as string[]).filter(Boolean).sort(),
    cities: [...new Set([...(appCities as string[]), ...(userCities as string[])].map((c) => c.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    opportunities: opps.map((o) => ({ id: o.id, title: o.title, type: o.type, status: o.status, applications: o.applicationsCount })),
  };
  res.json(facets);
});

const exportQuery = applicationFilterSchema.extend({ format: z.enum(["xlsx", "csv"]).default("xlsx") });

/** Excel or CSV of every application matching the current filters. */
adminRouter.get("/applications/export", async (req, res) => {
  const q = query(req, exportQuery);
  const docs = await findForExport(q);
  await sendSpreadsheet(res, docs, q.format, (id) => `${config.publicWebUrl}/api/admin/applications/${id}/resume`);
});

/** ZIP of every matching resume, grouped by opportunity, with an applications.xlsx index. */
adminRouter.get("/applications/resumes.zip", async (req, res) => {
  const q = query(req, applicationFilterSchema);
  const docs = await findForExport(q);
  if (!docs.some((a) => a.resume)) throw notFound("Resumes for these filters");
  await sendResumeZip(res, docs, { via: "zip", by: currentUser(req).email, ip: req.ip });
});

adminRouter.patch("/applications/:id/status", async (req, res) => {
  const input = body(req, applicationStatusSchema);
  const app = await ApplicationModel.findById(objectIdParam(req));
  if (!app) throw notFound("Application");
  const changed = app.status !== input.status;
  app.status = input.status;
  app.history.push({ status: input.status, note: input.note, at: new Date(), by: currentUser(req)._id });
  await app.save();
  await refreshShareLink(app);
  await app.populate(["opportunity", "user"]);

  if (changed) {
    const candidate = app.user as unknown as UserDoc | null;
    const opp = app.opportunity as unknown as OpportunityDoc | null;
    if (candidate?.email && opp?.title) void sendApplicationStatusEmail(candidate, opp, input.status, input.note);
  }
  res.json(toApplicationDTO(app, { withCandidate: true }));
});

/** Replace an application's share link; the old link stops working. */
adminRouter.post("/applications/:id/share-link", async (req, res) => {
  const app = await ApplicationModel.findById(objectIdParam(req));
  if (!app) throw notFound("Application");
  await refreshShareLink(app, true);
  await app.populate(["opportunity", "user"]);
  res.json(toApplicationDTO(app, { withCandidate: true }));
});

adminRouter.get("/applications/:id/resume", async (req, res, next) => {
  const app = await ApplicationModel.findById(objectIdParam(req)).populate("user");
  if (!app?.resume) throw notFound("Resume");
  const name = (app.user as unknown as { name?: string })?.name ?? "candidate";
  const ext = path.extname(app.resume.storedName);
  sendStoredFile(res, next, RESUME_DIR, app.resume.storedName, `${name.replace(/[^\w -]/g, "")} - resume${ext}`, {
    via: "admin",
    by: currentUser(req).email,
    ip: req.ip,
    applicationId: app.id,
    originalName: app.resume.fileName,
  });
});

/* ------------------------------------------------------------ candidates */

adminRouter.get("/candidates", async (req, res) => {
  const q = query(req, candidateFilterSchema.extend({ page, limit }));
  const filter = buildCandidateFilter(q);
  const [docs, total] = await Promise.all([
    UserModel.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit),
    UserModel.countDocuments(filter),
  ]);
  res.json(paginate(docs.map(toUserDTO), q.page, q.limit, total));
});

adminRouter.get("/candidates/export", async (req, res) => {
  const q = query(req, candidateFilterSchema.extend({ format: z.enum(["xlsx", "csv"]).default("xlsx") }));
  const users = await UserModel.find(buildCandidateFilter(q)).sort({ createdAt: -1 }).limit(EXPORT_MAX_ROWS);
  await sendCandidatesSheet(res, users, q.format);
});

/* --------------------------------------------------------- announcements */

const announcementFields = (input: ReturnType<typeof announcementSchema.parse>) => ({
  ...input,
  startsAt: input.startsAt ? new Date(input.startsAt) : null,
  endsAt: input.endsAt ? new Date(input.endsAt) : null,
});

adminRouter.get("/announcements", async (_req, res) => {
  const docs = await AnnouncementModel.find().sort({ active: -1, updatedAt: -1 });
  res.json(docs.map(toAnnouncementDTO));
});

adminRouter.post("/announcements", async (req, res) => {
  const input = body(req, announcementSchema);
  const doc = await AnnouncementModel.create({ ...announcementFields(input), createdBy: currentUser(req)._id });
  res.status(201).json(toAnnouncementDTO(doc));
});

adminRouter.put("/announcements/:id", async (req, res) => {
  const input = body(req, announcementSchema);
  const doc = await AnnouncementModel.findById(objectIdParam(req));
  if (!doc) throw notFound("Announcement");
  doc.set(announcementFields(input));
  await doc.save();
  res.json(toAnnouncementDTO(doc));
});

adminRouter.patch("/announcements/:id/active", async (req, res) => {
  const { active } = body(req, z.object({ active: z.boolean() }));
  const doc = await AnnouncementModel.findById(objectIdParam(req));
  if (!doc) throw notFound("Announcement");
  doc.active = active;
  await doc.save();
  res.json(toAnnouncementDTO(doc));
});

adminRouter.delete("/announcements/:id", async (req, res) => {
  const deleted = await AnnouncementModel.findByIdAndDelete(objectIdParam(req));
  if (!deleted) throw notFound("Announcement");
  res.status(204).end();
});

/* -------------------------------------------------------------- api keys */

adminRouter.get("/api-keys", async (_req, res) => {
  const keys = await ApiKeyModel.find().sort({ revokedAt: 1, createdAt: -1 });
  res.json(keys.map(toApiKeyDTO));
});

adminRouter.post("/api-keys", async (req, res) => {
  const input = body(req, apiKeyCreateSchema);
  const secret = `dbz_live_${crypto.randomBytes(24).toString("base64url")}`;
  const key = await ApiKeyModel.create({
    ...input,
    prefix: secret.slice(0, 13),
    hash: hashApiKey(secret),
    createdBy: currentUser(req)._id,
  });
  // The only time the full key is ever returned.
  res.status(201).json({ key: toApiKeyDTO(key), secret });
});

adminRouter.post("/api-keys/:id/revoke", async (req, res) => {
  const key = await ApiKeyModel.findById(objectIdParam(req));
  if (!key) throw notFound("API key");
  key.revokedAt ??= new Date();
  await key.save();
  res.json(toApiKeyDTO(key));
});

adminRouter.get("/api-keys/:id/usage", async (req, res) => {
  const id = objectIdParam(req);
  const since = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
  const rows = await ApiUsageModel.find({ key: id, day: { $gte: since } }).sort({ day: 1 });
  const byDay = new Map(rows.map((r) => [r.day, r.count]));
  const today = startOfTodayUTC().getTime();
  res.json(
    Array.from({ length: 30 }, (_, i) => {
      const day = new Date(today - (29 - i) * 86_400_000).toISOString().slice(0, 10);
      return { day, count: byDay.get(day) ?? 0 };
    }),
  );
});

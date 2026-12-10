import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { ensureUploadDirs, RESUME_DIR } from "../lib/uploads";
import { ApplicationModel, MigrationModel, newShareToken, OpportunityModel, UserModel } from "../models";

/**
 * Data migrations, run once each on startup (after the admin exists).
 * A migration returns false to be retried on the next start (e.g. its data isn't there yet).
 */

/** Files shipped with migrations. In the Docker image this is /app/migration-assets. */
const ASSETS_DIR = path.resolve(process.env.MIGRATION_ASSETS_DIR ?? "migration-assets");

interface OfflineApplication {
  opportunityId: string;
  candidate: { name: string; email: string; phone: string; city: string; education: string; experienceYears: number | null };
  resumeAsset: string;
  /** When the application was actually received. */
  receivedAt: Date;
  note: string;
  source: string;
}

/** Add an application that was received outside the portal, with its resume copied into storage. */
async function addOfflineApplication(a: OfflineApplication): Promise<boolean> {
  const opp = await OpportunityModel.findById(a.opportunityId);
  if (!opp) {
    console.warn(`[migration] opportunity ${a.opportunityId} not found; will retry on next start`);
    return false;
  }
  const src = path.join(ASSETS_DIR, a.resumeAsset);
  if (!fs.existsSync(src)) {
    console.warn(`[migration] resume ${src} missing from the image; will retry on next start`);
    return false;
  }

  const email = a.candidate.email.trim().toLowerCase();
  let user = await UserModel.findOne({ email });
  if (user && (await ApplicationModel.exists({ opportunity: opp._id, user: user._id }))) {
    console.log(`[migration] ${email} already applied for "${opp.title}"; nothing to do`);
    return true;
  }

  ensureUploadDirs();
  const ext = path.extname(src).toLowerCase();
  const storedName = `migrated-${crypto.createHash("sha256").update(`${email}:${a.opportunityId}`).digest("hex").slice(0, 16)}${ext}`;
  const dest = path.join(RESUME_DIR, storedName);
  if (!fs.existsSync(dest)) fs.copyFileSync(src, dest);
  const resume = {
    fileName: a.resumeAsset,
    storedName,
    mimeType: ext === ".pdf" ? "application/pdf" : ext === ".doc" ? "application/msword" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    size: fs.statSync(dest).size,
    uploadedAt: a.receivedAt,
  };

  if (!user) {
    user = await UserModel.create({
      ...a.candidate,
      email,
      role: "candidate",
      // Random and never shown: the candidate signs in after "Forgot password".
      passwordHash: await bcrypt.hash(crypto.randomBytes(24).toString("base64url"), 12),
      resume,
    });
  } else {
    user.phone ||= a.candidate.phone;
    user.city ||= a.candidate.city;
    user.education ||= a.candidate.education;
    user.experienceYears ??= a.candidate.experienceYears;
    user.resume ??= resume;
    await user.save();
  }

  // Dated when it was actually received; timestamps are set by hand so Mongoose keeps them.
  await ApplicationModel.create(
    [
      {
        opportunity: opp._id,
        user: user._id,
        phone: a.candidate.phone,
        city: a.candidate.city,
        source: a.source,
        resume,
        status: "submitted",
        history: [{ status: "submitted", note: a.note, at: a.receivedAt }],
        createdAt: a.receivedAt,
        updatedAt: a.receivedAt,
      },
    ],
    { timestamps: false },
  );
  await OpportunityModel.updateOne({ _id: opp._id }, { $inc: { applicationsCount: 1 } });
  console.log(`[migration] added ${user.name}'s application for "${opp.title}"`);
  return true;
}

/** Give every application stored before share links existed its own link. */
async function backfillShareTokens(): Promise<boolean> {
  const missing = await ApplicationModel.collection.find({ $or: [{ shareToken: { $exists: false } }, { shareToken: null }] }, { projection: { _id: 1 } }).toArray();
  for (const { _id } of missing) {
    await ApplicationModel.collection.updateOne({ _id }, { $set: { shareToken: newShareToken(), shareTokenAt: new Date() } });
  }
  if (missing.length) console.log(`[migration] added share links to ${missing.length} application(s)`);
  return true;
}

const MIGRATIONS: { name: string; run: () => Promise<boolean> }[] = [
  {
    name: "2026-12-04-offline-application-me-officer-syed-azib-anjum-shah",
    run: () =>
      addOfflineApplication({
        opportunityId: "6afc0736115c96624e49e503", // M&E Officer
        candidate: {
          name: "Syed Azib Anjum Shah",
          email: "azib.anjum@gmail.com",
          phone: "0303 2751945",
          city: "Quetta",
          education: "BS Chemical Engineering (BUITEMS); MS Chemical Engineering (thesis in progress)",
          experienceYears: 3,
        },
        resumeAsset: "Syed_Azib_Anjum_CV_Experience_Degree_CNIC.pdf",
        receivedAt: new Date("2026-12-01T12:00:00+05:00"),
        note: "Received offline on 1 Dec 2026 (CV, experience letter, degree, CNIC); entered by admin",
        source: "offline",
      }),
  },
];

export async function runMigrations(): Promise<void> {
  // Not recorded: cheap, and also covers anything inserted without the default.
  await backfillShareTokens().catch((err) => console.error("[migration] share links:", err));
  for (const m of MIGRATIONS) {
    if (await MigrationModel.exists({ name: m.name })) continue;
    try {
      if (await m.run()) await MigrationModel.create({ name: m.name });
    } catch (err) {
      // Never block the server from starting because of a data migration.
      console.error(`[migration] ${m.name} failed:`, err);
    }
  }
}

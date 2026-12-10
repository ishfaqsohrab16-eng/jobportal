import { useEffect } from "react";
import { Link, useParams } from "react-router";
import { motion } from "motion/react";
import { ArrowSquareOut, Briefcase, DownloadSimple, Envelope, FileText, GraduationCap, LinkSimple, LinkedinLogo, MapPin, Phone, Timer, WarningCircle } from "@phosphor-icons/react";
import { formatDate, OPPORTUNITY_TYPE_META } from "@digibizz/jobs-shared";
import { useSharedApplicationQuery } from "@/store/api";
import { Logo } from "@/components/brand/Logo";
import { Avatar, Badge, Skeleton } from "@/components/ui";
import { errorMessage } from "@/lib/errors";

function Row({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-xl bg-well p-3 text-sm">
      <span className="mt-0.5 text-muted">{icon}</span>
      <span className="min-w-0">
        <span className="block text-[11px] uppercase tracking-wider text-muted">{label}</span>
        <span className="block break-words">{children}</span>
      </span>
    </div>
  );
}

/** Read-only view of one application, opened from its share link. No sign-in needed. */
export default function SharedApplication() {
  const { token = "" } = useParams();
  const { data, isLoading, error } = useSharedApplicationQuery(token);

  useEffect(() => {
    document.title = data ? `${data.candidate.name} · Application · DigiBizz Jobs` : "Application · DigiBizz Jobs";
    // Keep shared candidate pages out of search engines.
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, [data]);

  const base = `/api/shared/applications/${encodeURIComponent(token)}/resume`;
  const isPdf = data?.resume?.mimeType === "application/pdf";

  return (
    <div className="min-h-dvh bg-paper">
      <header className="border-b border-line">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link to="/" aria-label="DigiBizz Jobs home">
            <Logo animate={false} />
          </Link>
          <Badge tone="info">Shared application</Badge>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-6">
        {isLoading ? (
          <>
            <Skeleton className="h-40" />
            <Skeleton className="h-[60vh]" />
          </>
        ) : !data ? (
          <div className="panel flex flex-col items-center gap-3 px-6 py-16 text-center">
            <WarningCircle className="size-10 text-warn" />
            <h1 className="text-lg font-semibold">This link isn't available</h1>
            <p className="max-w-sm text-sm text-muted">{errorMessage(error, "The link may be wrong or may have expired. Ask DigiBizz for a new one.")}</p>
          </div>
        ) : (
          <>
            <motion.section initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="panel space-y-5 p-5 sm:p-6">
              <div className="flex items-center gap-4">
                <Avatar name={data.candidate.name} size={60} className="rounded-2xl" />
                <div className="min-w-0">
                  <h1 className="text-xl font-semibold sm:text-2xl">{data.candidate.name}</h1>
                  <p className="text-sm text-muted">{data.candidate.headline || "Candidate"}</p>
                </div>
              </div>

              <div className="rounded-2xl border border-line p-4 text-sm">
                <p className="text-xs uppercase tracking-wider text-muted">Applied for</p>
                <p className="mt-1 text-base font-semibold">{data.opportunity.title}</p>
                <p className="text-muted">
                  {OPPORTUNITY_TYPE_META[data.opportunity.type]?.label} · {data.opportunity.organizationName} · {formatDate(data.appliedAt)} · via {data.source}
                </p>
                {data.expectedSalary != null && (
                  <p className="mt-2">
                    Expected: <b>PKR {data.expectedSalary.toLocaleString()}</b>
                  </p>
                )}
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <Row icon={<Envelope className="size-4" />} label="Email">
                  <a href={`mailto:${data.candidate.email}`} className="hover:text-brand">
                    {data.candidate.email}
                  </a>
                </Row>
                <Row icon={<Phone className="size-4" />} label="Phone">
                  <a href={`tel:${data.candidate.phone}`} className="hover:text-brand">
                    {data.candidate.phone || "—"}
                  </a>
                </Row>
                {data.candidate.city && (
                  <Row icon={<MapPin className="size-4" />} label="City">
                    {data.candidate.city}
                  </Row>
                )}
                {data.candidate.education && (
                  <Row icon={<GraduationCap className="size-4" />} label="Education">
                    {data.candidate.education}
                  </Row>
                )}
                {data.candidate.experienceYears != null && (
                  <Row icon={<Timer className="size-4" />} label="Experience">
                    {data.candidate.experienceYears} years
                  </Row>
                )}
                {data.candidate.linkedinUrl && (
                  <Row icon={<LinkedinLogo className="size-4" />} label="LinkedIn">
                    <a href={data.candidate.linkedinUrl} target="_blank" rel="noopener noreferrer" className="hover:text-brand">
                      {data.candidate.linkedinUrl.replace(/^https?:\/\/(www\.)?/, "")}
                    </a>
                  </Row>
                )}
              </div>

              {!!data.candidate.skills.length && (
                <div className="flex flex-wrap gap-1.5">
                  {data.candidate.skills.map((s) => (
                    <Badge key={s}>{s}</Badge>
                  ))}
                </div>
              )}
            </motion.section>

            {data.coverLetter && (
              <section className="panel p-5 sm:p-6">
                <h2 className="mb-3 flex items-center gap-2 font-semibold">
                  <FileText className="size-5 text-muted" /> Cover letter
                </h2>
                <p className="prose-plain rounded-2xl bg-well p-4 text-sm">{data.coverLetter}</p>
              </section>
            )}

            <section className="panel p-4 sm:p-6">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 font-semibold">
                  <Briefcase className="size-5 text-muted" /> Resume
                </h2>
                {data.resume && (
                  <div className="flex gap-2">
                    <a href={base} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-line px-3 text-sm hover:bg-surface-2">
                      <ArrowSquareOut className="size-4" /> Open full screen
                    </a>
                    <a href={`${base}?download=1`} className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-brand px-3 text-sm font-medium text-[#04120b]">
                      <DownloadSimple className="size-4" /> Download
                    </a>
                  </div>
                )}
              </div>
              {!data.resume ? (
                <p className="text-sm text-muted">No resume was attached.</p>
              ) : isPdf ? (
                <iframe src={base} title={`${data.candidate.name} resume`} className="h-[80vh] w-full rounded-xl border border-line bg-white" />
              ) : (
                <p className="rounded-xl bg-well p-4 text-sm text-muted">
                  {data.resume.fileName} is a Word document, which browsers can't show here. Use Download to open it.
                </p>
              )}
            </section>

            <p className="flex items-center justify-center gap-1.5 pb-6 text-center text-xs text-muted">
              <LinkSimple className="size-3.5" /> Anyone with this link can see this page. It expires automatically after 30 days.
            </p>
          </>
        )}
      </main>
    </div>
  );
}

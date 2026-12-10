import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react";
import type {
  AdminOverview,
  AnnouncementDTO,
  AnnouncementInput,
  ChangePasswordInput,
  DeleteOpportunityInput,
  DeleteOpportunityResult,
  ForgotPasswordInput,
  ResetPasswordInput,
  ApiKeyCreateInput,
  ApiKeyDTO,
  ApplicationDTO,
  ApplicationFacets,
  ApplicationStatus,
  ApplyInput,
  LoginInput,
  OpportunityDTO,
  OpportunityInput,
  OpportunityStatus,
  OpportunityType,
  Paginated,
  ProfileInput,
  PublicStats,
  RegisterInput,
  SharedApplicationDTO,
  UserDTO,
} from "@digibizz/jobs-shared";

type Params = Record<string, string | number | undefined | null>;

/** Drop empty values so the cache key and URL stay clean. */
const clean = (p: Params = {}) =>
  Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== ""));

export interface Facets {
  cities: { value: string; count: number }[];
  fields: { value: string; count: number }[];
  workModes: { value: string; count: number }[];
}

export const api = createApi({
  reducerPath: "api",
  baseQuery: fetchBaseQuery({ baseUrl: "/api", credentials: "include" }),
  tagTypes: ["Me", "Opportunity", "Saved", "Application", "ApiKey", "Stats", "Overview", "Candidate", "Announcement"],
  endpoints: (b) => ({
    /* ------------------------------------------------------------ public */
    stats: b.query<PublicStats, void>({ query: () => "/stats", providesTags: ["Stats"] }),
    facets: b.query<Facets, OpportunityType | undefined>({
      query: (type) => ({ url: "/facets", params: clean({ type }) }),
    }),
    opportunities: b.query<Paginated<OpportunityDTO>, Params>({
      query: (params) => ({ url: "/opportunities", params: clean(params) }),
      providesTags: (r) => [...(r?.items.map((o) => ({ type: "Opportunity" as const, id: o.id })) ?? []), { type: "Opportunity", id: "LIST" }],
    }),
    opportunity: b.query<OpportunityDTO, string>({
      query: (slug) => `/opportunities/${slug}`,
      providesTags: (r) => (r ? [{ type: "Opportunity", id: r.id }, "Me"] : []),
    }),
    similar: b.query<OpportunityDTO[], string>({ query: (slug) => `/opportunities/${slug}/similar` }),

    /* -------------------------------------------------------------- auth */
    me: b.query<{ user: UserDTO }, void>({ query: () => "/auth/me", providesTags: ["Me"] }),
    login: b.mutation<{ user: UserDTO }, LoginInput>({
      query: (body) => ({ url: "/auth/login", method: "POST", body }),
      invalidatesTags: ["Me", "Saved", "Application", "Opportunity"],
    }),
    register: b.mutation<{ user: UserDTO }, RegisterInput>({
      query: (body) => ({ url: "/auth/register", method: "POST", body }),
      invalidatesTags: ["Me"],
    }),
    logout: b.mutation<void, void>({ query: () => ({ url: "/auth/logout", method: "POST" }) }),
    changePassword: b.mutation<void, ChangePasswordInput>({
      query: (body) => ({ url: "/auth/password", method: "POST", body }),
    }),
    forgotPassword: b.mutation<{ message: string }, ForgotPasswordInput>({
      query: (body) => ({ url: "/auth/forgot-password", method: "POST", body }),
    }),
    resetPassword: b.mutation<{ user: UserDTO }, ResetPasswordInput>({
      query: (body) => ({ url: "/auth/reset-password", method: "POST", body }),
      invalidatesTags: ["Me"],
    }),

    /* ---------------------------------------------------------- candidate */
    updateProfile: b.mutation<{ user: UserDTO }, ProfileInput>({
      query: (body) => ({ url: "/me/profile", method: "PUT", body }),
      invalidatesTags: ["Me"],
    }),
    uploadResume: b.mutation<{ user: UserDTO }, File>({
      query: (file) => {
        const body = new FormData();
        body.append("resume", file);
        return { url: "/me/resume", method: "PUT", body };
      },
      invalidatesTags: ["Me"],
    }),
    deleteResume: b.mutation<{ user: UserDTO }, void>({
      query: () => ({ url: "/me/resume", method: "DELETE" }),
      invalidatesTags: ["Me"],
    }),
    saved: b.query<OpportunityDTO[], void>({ query: () => "/me/saved", providesTags: ["Saved"] }),
    toggleSave: b.mutation<void, { id: string; save: boolean }>({
      query: ({ id, save }) => ({ url: `/me/saved/${id}`, method: save ? "PUT" : "DELETE" }),
      invalidatesTags: (_r, _e, { id }) => ["Saved", { type: "Opportunity", id }],
    }),
    myApplications: b.query<ApplicationDTO[], void>({ query: () => "/me/applications", providesTags: ["Application"] }),
    apply: b.mutation<ApplicationDTO, { id: string; body: ApplyInput }>({
      query: ({ id, body }) => ({ url: `/me/applications/${id}`, method: "POST", body }),
      invalidatesTags: (_r, _e, { id }) => ["Application", { type: "Opportunity", id }],
    }),
    withdraw: b.mutation<ApplicationDTO, string>({
      query: (id) => ({ url: `/me/applications/${id}/withdraw`, method: "POST" }),
      invalidatesTags: ["Application", "Opportunity"],
    }),

    /* -------------------------------------------------------------- admin */
    overview: b.query<AdminOverview, void>({ query: () => "/admin/overview", providesTags: ["Overview"] }),
    adminOpportunities: b.query<Paginated<OpportunityDTO>, Params>({
      query: (params) => ({ url: "/admin/opportunities", params: clean(params) }),
      providesTags: [{ type: "Opportunity", id: "ADMIN" }],
    }),
    adminOpportunity: b.query<OpportunityDTO, string>({
      query: (id) => `/admin/opportunities/${id}`,
      providesTags: (_r, _e, id) => [{ type: "Opportunity", id }],
    }),
    saveOpportunity: b.mutation<OpportunityDTO, { id?: string; body: OpportunityInput }>({
      query: ({ id, body }) => ({ url: id ? `/admin/opportunities/${id}` : "/admin/opportunities", method: id ? "PUT" : "POST", body }),
      invalidatesTags: ["Opportunity", "Stats", "Overview"],
    }),
    setOpportunityStatus: b.mutation<OpportunityDTO, { id: string; status: OpportunityStatus }>({
      query: ({ id, status }) => ({ url: `/admin/opportunities/${id}/status`, method: "PATCH", body: { status } }),
      invalidatesTags: ["Opportunity", "Stats", "Overview"],
    }),
    duplicateOpportunity: b.mutation<OpportunityDTO, string>({
      query: (id) => ({ url: `/admin/opportunities/${id}/duplicate`, method: "POST" }),
      invalidatesTags: ["Opportunity"],
    }),
    deleteOpportunity: b.mutation<DeleteOpportunityResult, { id: string } & DeleteOpportunityInput>({
      query: ({ id, ...body }) => ({ url: `/admin/opportunities/${id}`, method: "DELETE", body }),
      invalidatesTags: ["Opportunity", "Stats", "Overview", "Application"],
    }),
    adminApplications: b.query<Paginated<ApplicationDTO>, Params>({
      query: (params) => ({ url: "/admin/applications", params: clean(params) }),
      providesTags: ["Application"],
    }),
    sharedApplication: b.query<SharedApplicationDTO, string>({ query: (token) => `/shared/applications/${encodeURIComponent(token)}` }),
    renewShareLink: b.mutation<ApplicationDTO, string>({
      query: (id) => ({ url: `/admin/applications/${id}/share-link`, method: "POST" }),
      invalidatesTags: ["Application"],
    }),
    applicationFacets: b.query<ApplicationFacets, void>({ query: () => "/admin/applications/facets", providesTags: ["Application"] }),
    setApplicationStatus: b.mutation<ApplicationDTO, { id: string; status: ApplicationStatus; note?: string }>({
      query: ({ id, ...body }) => ({ url: `/admin/applications/${id}/status`, method: "PATCH", body }),
      invalidatesTags: ["Application", "Overview"],
    }),
    candidates: b.query<Paginated<UserDTO>, Params>({
      query: (params) => ({ url: "/admin/candidates", params: clean(params) }),
      providesTags: ["Candidate"],
    }),
    publicAnnouncements: b.query<AnnouncementDTO[], void>({ query: () => "/announcements", providesTags: ["Announcement"] }),
    adminAnnouncements: b.query<AnnouncementDTO[], void>({ query: () => "/admin/announcements", providesTags: ["Announcement"] }),
    saveAnnouncement: b.mutation<AnnouncementDTO, { id?: string; body: AnnouncementInput }>({
      query: ({ id, body }) => ({ url: id ? `/admin/announcements/${id}` : "/admin/announcements", method: id ? "PUT" : "POST", body }),
      invalidatesTags: ["Announcement"],
    }),
    setAnnouncementActive: b.mutation<AnnouncementDTO, { id: string; active: boolean }>({
      query: ({ id, active }) => ({ url: `/admin/announcements/${id}/active`, method: "PATCH", body: { active } }),
      invalidatesTags: ["Announcement"],
    }),
    deleteAnnouncement: b.mutation<void, string>({
      query: (id) => ({ url: `/admin/announcements/${id}`, method: "DELETE" }),
      invalidatesTags: ["Announcement"],
    }),
    apiKeys: b.query<ApiKeyDTO[], void>({ query: () => "/admin/api-keys", providesTags: ["ApiKey"] }),
    createApiKey: b.mutation<{ key: ApiKeyDTO; secret: string }, ApiKeyCreateInput>({
      query: (body) => ({ url: "/admin/api-keys", method: "POST", body }),
      invalidatesTags: ["ApiKey"],
    }),
    revokeApiKey: b.mutation<ApiKeyDTO, string>({
      query: (id) => ({ url: `/admin/api-keys/${id}/revoke`, method: "POST" }),
      invalidatesTags: ["ApiKey"],
    }),
    apiKeyUsage: b.query<{ day: string; count: number }[], string>({
      query: (id) => `/admin/api-keys/${id}/usage`,
      providesTags: ["ApiKey"],
    }),
  }),
});

export const {
  useStatsQuery,
  useFacetsQuery,
  useOpportunitiesQuery,
  useOpportunityQuery,
  useSimilarQuery,
  useMeQuery,
  useLoginMutation,
  useRegisterMutation,
  useLogoutMutation,
  useChangePasswordMutation,
  useForgotPasswordMutation,
  useResetPasswordMutation,
  useUpdateProfileMutation,
  useUploadResumeMutation,
  useDeleteResumeMutation,
  useSavedQuery,
  useToggleSaveMutation,
  useMyApplicationsQuery,
  useApplyMutation,
  useWithdrawMutation,
  useOverviewQuery,
  useAdminOpportunitiesQuery,
  useAdminOpportunityQuery,
  useSaveOpportunityMutation,
  useSetOpportunityStatusMutation,
  useDuplicateOpportunityMutation,
  useDeleteOpportunityMutation,
  useAdminApplicationsQuery,
  useSetApplicationStatusMutation,
  useApplicationFacetsQuery,
  useSharedApplicationQuery,
  useRenewShareLinkMutation,
  useCandidatesQuery,
  usePublicAnnouncementsQuery,
  useAdminAnnouncementsQuery,
  useSaveAnnouncementMutation,
  useSetAnnouncementActiveMutation,
  useDeleteAnnouncementMutation,
  useApiKeysQuery,
  useCreateApiKeyMutation,
  useRevokeApiKeyMutation,
  useApiKeyUsageQuery,
} = api;

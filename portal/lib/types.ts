export type ProjectStatus =
  | "lead"
  | "quoted"
  | "active"
  | "review"
  | "completed"
  | "archived";

export const PROJECT_STATUSES: ProjectStatus[] = [
  "lead",
  "quoted",
  "active",
  "review",
  "completed",
  "archived",
];

export const MILESTONE_STATUSES = [
  "pending",
  "in_progress",
  "submitted",
  "approved",
  "revision_requested",
] as const;

export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];

export interface Project {
  id: string;
  client_id: string;
  booking_id: string | null;
  title: string;
  description: string | null;
  status: ProjectStatus;
  progress_percent: number;
  start_date: string | null;
  target_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProjectAssignment {
  id: string;
  project_id: string;
  staff_id: string;
  created_at: string;
}

export interface AcademyCourse {
  id: string;
  name: string;
  description: string | null;
  duration_weeks: number | null;
  price_ugx: number | null;
  price_usd: number | null;
  intake_dates: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Milestone {
  id: string;
  project_id: string;
  title: string;
  description: string | null;
  weight_percent: number;
  status: MilestoneStatus;
  due_date: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface ProjectUpdate {
  id: string;
  project_id: string;
  author_id: string;
  content: string;
  is_internal: boolean;
  created_at: string;
}

export interface Deliverable {
  id: string;
  project_id: string;
  name: string;
  file_url: string | null;
  file_type: string | null;
  file_size_bytes: number | null;
  is_visible_to_client: boolean;
  created_at: string;
}

export type DeliveryStatus = "uploading" | "ready" | "expired" | "deleted";

export interface DeliveryFileView {
  id: string;
  delivery_id: string;
  relative_path: string;
  size_bytes: number;
  content_type: string;
  kind: "image" | "video" | "audio" | "document" | "archive";
  status: "pending" | "ready";
  width: number | null;
  height: number | null;
  /** grid image (photo thumbnail or video poster) */
  thumb_url: string | null;
  /** large view (web size, 2048 px); originals come only from the download actions */
  preview_url: string | null;
  album_id?: string | null;
  /** staff-set order within its album (null: by name) */
  position?: number | null;
  /** staff hid it from the client and share links */
  hidden?: boolean;
  /** the signed-in viewer hearted it */
  favourite?: boolean;
  /** staff only: how many people hearted it */
  fav_count?: number;
}

export interface DeliveryLock {
  /** at least one issued (not draft or cancelled) invoice on the project */
  issued: boolean;
  /** every issued invoice on the project is paid in full */
  cleared: boolean;
  /** still owed on the project's invoices */
  balance: number;
  currency: string;
  /** the first open invoice, for the "Pay" button */
  payInvoiceId: string | null;
  /** that invoice's number and what is still owed on it */
  payInvoiceNumber?: string | null;
  payInvoiceBalance?: number;
  /** how many invoices on the project are still open */
  openCount?: number;
  /** the client can pay online (Paystack set up for this currency) */
  payOnline?: boolean;
  /** staff unlocked downloads early */
  unlocked: boolean;
  /** this viewer may download originals */
  canDownload: boolean;
}

export interface DeliveryAlbum {
  id: string;
  name: string;
  /** which part of the gallery: Photos, or Films (Highlights, Feature film, Full video…) */
  section: "photos" | "films";
  /** the photo shown at the top when the album is opened (staff choose it) */
  cover_file_id?: string | null;
}

export interface DeliveryComment {
  id: string;
  file_id: string;
  body: string;
  created_at: string;
  resolved_at: string | null;
  /** staff only: who wrote it */
  author?: string;
}

export interface Delivery {
  id: string;
  project_id: string;
  title: string;
  status: DeliveryStatus;
  is_visible_to_client: boolean;
  downloads_unlocked: boolean;
  cover_file_id: string | null;
  file_count: number;
  total_bytes: number;
  created_at: string;
  ready_at: string | null;
  published_at: string | null;
  expires_at: string | null;
  purged_at: string | null;
  uploaded_count: number;
  pending_count: number;
  pending_bytes: number;
  all_bytes: number;
  cover_url: string | null;
  favourites: number;
  lock: DeliveryLock;
  share_path?: string | null;
  /** album selection: the client chooses up to this many photos (null: off) */
  selection_limit?: number | null;
  selection_label?: string | null;
  selection_submitted_at?: string | null;
  /** first time the client downloaded anything */
  client_downloaded_at?: string | null;
  /** "Your gallery is ready" email sent */
  client_notified_at?: string | null;
  /** the client asked the studio for more time */
  more_time_requested_at?: string | null;
  /** share-link guests may download web-size photos */
  guest_downloads?: boolean;
  /** cover layout: full-width photo, photo beside the title, or title over the photo */
  cover_style?: "full" | "split" | "title";
  /** comments on photos (client: their own; staff: all) */
  comments?: DeliveryComment[];
  /** staff: how often the gallery was opened */
  views?: { client: number; guest: number; clientLast: string | null; guestLast: string | null };
  albums?: DeliveryAlbum[];
  /** staff, when no invoice is linked to the project: the client's issued invoices without a project */
  unlinked_invoices?: { id: string; invoice_number: string; status: string; total: number; currency: string; issue_date: string }[];
  files: DeliveryFileView[];
}

export const BOOKING_TYPES = [
  "consultation",
  "service_package",
  "academy_enrollment",
  "custom_request",
] as const;

export type BookingType = (typeof BOOKING_TYPES)[number];

export const BOOKING_TYPE_LABEL: Record<BookingType, string> = {
  consultation: "Consultation",
  service_package: "Service Package",
  academy_enrollment: "Academy Enrollment",
  custom_request: "Custom Request",
};

export const BOOKING_STATUSES = [
  "pending",
  "confirmed",
  "completed",
  "cancelled",
] as const;

export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const BOOKING_STATUS_BADGE: Record<BookingStatus, string> = {
  pending: "bg-amber-100 text-amber-700",
  confirmed: "bg-blue-100 text-blue-700",
  completed: "bg-green-100 text-green-700",
  cancelled: "bg-gray-100 text-gray-500",
};

export interface Profile {
  id: string;
  email: string;
  role: "admin" | "finance" | "staff" | "client";
  full_name: string | null;
  company_name: string | null;
  phone: string | null;
  billing_address: string | null;
  tax_id: string | null;
  external_portal_url: string | null;
  created_at: string;
  updated_at: string;
}

export type LeadStatus = "new" | "contacted" | "converted" | "archived";

export const INVOICE_STATUSES = [
  "draft",
  "sent",
  "paid",
  "partially paid",
  "overdue",
  "cancelled",
] as const;

export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const INVOICE_STATUS_BADGE: Record<InvoiceStatus, string> = {
  draft: "bg-gray-100 text-gray-500",
  sent: "bg-blue-100 text-blue-700",
  paid: "bg-green-100 text-green-700",
  "partially paid": "bg-amber-100 text-amber-700",
  overdue: "bg-red-100 text-red-700",
  cancelled: "bg-gray-100 text-gray-400",
};

export interface Service {
  id: string;
  name: string;
  description: string | null;
  price_ugx: number | null;
  price_usd: number | null;
  duration_days: number | null;
  deliverables: string | null;
  is_active: boolean;
  created_at: string;
}

export interface Booking {
  id: string;
  client_id: string;
  type: BookingType;
  status: BookingStatus;
  service_id: string | null;
  title: string;
  description: string | null;
  scheduled_at: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface Lead {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  service_interest: string | null;
  message: string | null;
  status: LeadStatus;
  source: string | null;
  converted_client_id: string | null;
  created_at: string;
}

export const STATUS_BADGE: Record<ProjectStatus, string> = {
  lead: "bg-gray-100 text-gray-700",
  quoted: "bg-blue-100 text-blue-700",
  active: "bg-amber-100 text-amber-700",
  review: "bg-purple-100 text-purple-700",
  completed: "bg-green-100 text-green-700",
  archived: "bg-gray-100 text-gray-500",
};

export interface Invoice {
  id: string;
  client_id: string;
  project_id: string | null;
  invoice_number: string;
  status: InvoiceStatus;
  issue_date: string;
  due_date: string | null;
  subtotal: number;
  tax_rate: number;
  tax_amount: number;
  total: number;
  currency: string;
  notes: string | null;
  scope_of_work?: string | null;
  document_style?: "standard" | "service";
  service_period_start?: string | null;
  service_period_end?: string | null;
  agreement_id?: string | null;
  recurring_charge_id?: string | null;
  pdf_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface InvoiceLineItem {
  id: string;
  invoice_id: string;
  description: string;
  quantity: number;
  unit_price: number;
  amount: number;
  section?: string | null;
  detail?: string | null;
  unit?: string | null;
  period_start?: string | null;
  period_end?: string | null;
  position?: number;
  created_at: string;
}

export const PAYMENT_METHODS = [
  "paystack",
  "mobile_money",
  "bank_transfer",
  "cash",
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export interface Payment {
  id: string;
  invoice_id: string;
  amount: number;
  method: PaymentMethod;
  reference: string | null;
  paystack_reference: string | null;
  paid_at: string | null;
  recorded_by: string | null;
  created_at: string;
}

export interface Receipt {
  id: string;
  payment_id: string;
  invoice_id: string;
  receipt_number: string;
  pdf_url: string | null;
  created_at: string;
}

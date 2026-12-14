export type Role = "platform_admin" | "tenant_admin" | "agent" | "service";
export type Principal = { keyId: string; role: Role; tenantId: string | null; name: string };

export type Knowledge = {
  facts: string[];
  services: { name: string; price?: number; duration?: number; description?: string }[];
  hours: string;
  address: string;
  faqs: { q: string; a: string }[];
};

export type Template = {
  id: string;
  label: string;
  description: string;
  persona: string;
  terminology: { customer: string; booking: string; deal: string };
  goals: string[];
  lead_fields: { key: string; label: string; description: string }[];
  booking: { enabled: boolean; duration_minutes: number; hours: string };
  sample_knowledge: Knowledge;
};

export type LeadField = { key: string; label: string; description: string };

/** Tenant config: knowledge plus optional template overrides (AI business setup fills these in). */
export type TenantConfig = {
  assistant_name?: string;
  knowledge?: Knowledge;
  terminology?: Partial<Template["terminology"]>;
  persona?: string;
  goals?: string[];
  handoff_triggers?: string[];
  extra_lead_fields?: LeadField[];
  extra_guardrails?: string[];
  booking?: { enabled?: boolean; duration_minutes?: number; hours?: string };
};

export type BusinessDraft = { template_id: string; business_name: string | null; summary: string; config: TenantConfig };

export type Brief = {
  summary: string;
  customer_wants: string;
  details: { label: string; value: string }[];
  mood: "happy" | "neutral" | "confused" | "unhappy";
  suggested_reply: string;
  next_step: string;
  language: string;
  language_name: string;
};

export type Impact = {
  customer_messages: number;
  ai_replies: number;
  after_hours_answered: number;
  median_reply_seconds: number | null;
  staff_minutes_saved: number;
  bookings: number;
  estimated_revenue: number | null;
  avg_service_price: number | null;
  languages: { language: string; n: number }[];
  assumptions: { minutes_saved_per_reply: number; after_hours: string };
};

export type Tenant = {
  id: string;
  name: string;
  template_id: string;
  wa_phone_number_id: string | null;
  owner_phone: string | null;
  calendar_id: string | null;
  timezone: string;
  config: TenantConfig;
  created_at: string;
};

export type Stage = "inquiry" | "qualified" | "booked" | "won" | "lost";
export type Conversation = {
  id: string;
  tenant_id: string;
  channel: "whatsapp" | "web";
  customer_id: string;
  customer_name: string | null;
  status: "bot" | "human" | "opted_out";
  stage: Stage;
  crm_contact_id: string | null;
  crm_deal_id: string | null;
  last_intent: string | null;
  lead_score: number | null;
  sentiment: string | null;
  /** Customer's language code (en, hi, hinglish, mr, ta, te, bn, gu, kn); null until known. */
  language: string | null;
  last_message_at: string;
  last_message?: string;
};

export const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  hi: "Hindi",
  hinglish: "Hinglish",
  mr: "Marathi",
  ta: "Tamil",
  te: "Telugu",
  bn: "Bengali",
  gu: "Gujarati",
  kn: "Kannada",
};

export type Message = {
  id: number;
  direction: "in" | "out";
  sender: "customer" | "bot" | "agent" | "system";
  body: string;
  created_at: string;
};

export type CredentialField = { name: string; label: string; secret: boolean };
export type Provider = { id: string; label: string; credential_fields: CredentialField[] };
export type CrmSettings = {
  permissions: Record<"contact" | "deal" | "note", ("read" | "create" | "update")[]>;
  field_map: Record<string, string>;
  stage_map: Partial<Record<Stage, string>>;
};
export type CrmConnection = {
  provider: string;
  settings: CrmSettings;
  credentials: Record<string, string | null>;
};

export const STAGES: Stage[] = ["inquiry", "qualified", "booked", "won", "lost"];

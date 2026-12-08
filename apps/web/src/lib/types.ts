export type Role = "platform_admin" | "tenant_admin" | "agent" | "service";
export type Principal = { keyId: string; role: Role; tenantId: string | null; name: string };

export type Knowledge = {
  facts: string[];
  services: { name: string; price?: number; duration?: number }[];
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

export type Tenant = {
  id: string;
  name: string;
  template_id: string;
  wa_phone_number_id: string | null;
  owner_phone: string | null;
  calendar_id: string | null;
  timezone: string;
  config: { assistant_name?: string; knowledge?: Knowledge };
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

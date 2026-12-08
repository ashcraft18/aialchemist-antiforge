-- Multi-language support: the customer's language (en, hi, hinglish, mr, ta, te, bn, gu, kn),
-- detected from their messages. Automatic messages and CRM stage updates are sent in it.
-- NULL = not known yet (English is used). Valid codes are enforced by the API (domain/i18n.js).
ALTER TABLE conversations ADD COLUMN language text;

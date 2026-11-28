/**
 * Normalises a phone number to E.164 digits (no "+") and splits it into calling code and national number.
 *
 * WhatsApp sends numbers as E.164 digits already (e.g. "919876543210"). Numbers typed by people may carry
 * spaces, dashes, a leading "+", "00" or a trunk "0". The split assumes 10-digit national numbers
 * (India, US/Canada and many others); longer or shorter numbers keep everything after the configured
 * calling code as the national number.
 */
export function normalizePhone(raw, defaultCallingCode = '91') {
  if (raw === undefined || raw === null) return null;
  let digits = String(raw).replace(/[^\d+]/g, '');
  if (!digits) return null;
  if (digits.startsWith('+')) digits = digits.slice(1);
  else if (digits.startsWith('00')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  digits = digits.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;

  if (digits.length <= 10) digits = defaultCallingCode + digits;

  let callingCode;
  let nationalNumber;
  if (digits.startsWith(defaultCallingCode) && digits.length - defaultCallingCode.length >= 7) {
    callingCode = defaultCallingCode;
    nationalNumber = digits.slice(defaultCallingCode.length);
  } else {
    callingCode = digits.slice(0, digits.length - 10) || defaultCallingCode;
    nationalNumber = digits.slice(-10);
  }
  return { e164Digits: digits, e164: `+${digits}`, callingCode, nationalNumber };
}

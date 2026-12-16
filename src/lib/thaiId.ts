/**
 * Thai 13-digit national ID / tax ID validation: 13 digits plus the
 * weighted mod-11 check digit (weights 13..2 on the first 12 digits).
 */
export function isValidThaiId(id: string | null | undefined): boolean {
  const digits = (id || "").replace(/\D/g, "");
  if (!/^[0-9]{13}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(digits[i]) * (13 - i);
  return (11 - (sum % 11)) % 10 === Number(digits[12]);
}

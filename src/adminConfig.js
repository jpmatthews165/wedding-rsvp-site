// Google accounts allowed into /admin. This list only controls what the admin
// page shows; the real enforcement is the matching list in firestore.rules.
export const ADMIN_EMAILS = [
  'jpmatthews165@gmail.com',
  'snehaandjosh2027@gmail.com',
  'snehamaria15@gmail.com',
  'sneha.maria15@gmail.com', // same Gmail account as above; Firebase may report either spelling
];

// First names shown in shared conversations (Ask Claude → Design changes).
const NAMES = {
  'jpmatthews165@gmail.com': 'Josh',
  'snehaandjosh2027@gmail.com': 'Josh & Sneha',
  'snehamaria15@gmail.com': 'Sneha',
  'sneha.maria15@gmail.com': 'Sneha',
};
export const adminName = (email) => NAMES[String(email || '').toLowerCase()] || String(email || 'Someone').split('@')[0];

export const isAdminEmail = (email) =>
  !!email && ADMIN_EMAILS.map((e) => e.toLowerCase()).includes(email.toLowerCase());

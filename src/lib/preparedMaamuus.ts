// A Maamuus package is a menu flow, not a generic category USSD template.
// Never substitute a provider/category code (or PIN) for its own configuration.
type MaamuusPackage = {
  id: string;
  ussd_code?: string | null;
  menu1?: string | null;
  menu2?: string | null;
  sim_password?: string | null;
  is_discovery_root?: boolean;
};

type Instruction = {
  package_id?: string | null;
  code_template?: string | null;
  ussd_code?: string | null;
  sim_password?: string | null;
};

const cleanMenu = (value?: string | null) => String(value || '').trim().replace(/[,|#]/g, '').trim();
const is212 = (value?: string | null) => /^\*212\*/.test(String(value || '').trim());

export function buildPreparedMaamuusDelivery(
  pkg: MaamuusPackage,
  receiver: string,
  instruction?: Instruction | null,
): { ussdCode: string; pinCode: string | null } | null {
  const linkedTemplate = instruction?.package_id === pkg.id
    ? String(instruction.code_template || instruction.ussd_code || '').trim()
    : '';
  const linkedMaamuus = is212(linkedTemplate);
  if (!is212(pkg.ussd_code) && !pkg.is_discovery_root && !linkedMaamuus) return null;

  const phone = receiver.replace(/\D/g, '').replace(/^252(?=\d{9}$)/, '').replace(/^0(?=\d{9}$)/, '');
  if (!/^\d{9}$/.test(phone)) throw new Error('Maamuus: geli lambar qaataha oo sax ah');

  // The editor stores the base *212* on the package itself. Its saved menus
  // take precedence; only a package-linked *212* instruction can supply them.
  let menu1 = cleanMenu(pkg.menu1);
  let menu2 = cleanMenu(pkg.menu2);
  if (!menu1 && !menu2 && linkedMaamuus) {
    const fields = linkedTemplate.split('|')[1]?.split(',') || [];
    if (fields.length === 2) [menu1, menu2] = fields.map(cleanMenu);
  }
  if (!menu1 || !menu2 || /[{}<>]/.test(menu1 + menu2)) {
    throw new Error('Maamuus: buuxi Menu 1 iyo Menu 2 ka hor dirista');
  }

  const pinCode = String(pkg.sim_password || (linkedMaamuus ? instruction?.sim_password : '') || '').replace(/\D/g, '') || null;
  return { ussdCode: `*212*${phone}#|${menu1},${menu2}`, pinCode };
}

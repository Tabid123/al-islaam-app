// Public catalog only. No customer, order, payment or internal pricing data.
export type CatalogPackage = {
  provider: string;
  category: string;
  name: string;
  details: string;
  validity: string;
  price: number;
};

export type ChatMessage = { role: 'user' | 'assistant'; content: string };
const providers = ['Hormuud', 'Somnet', 'Somtel', 'Amtel', 'Somlink'];
const clean = (s: string) => s.trim().toLowerCase().replace(/[’‘']/g, '').replace(/[-_]/g, ' ').replace(/\s+/g, ' ');
const price = (n: number) => '$' + n.toFixed(2);
const providerOf = (s: string) => providers.find(p => new RegExp('\\b' + p.toLowerCase() + '\\b').test(s));
const bundleText = (p: CatalogPackage) => clean([p.name, p.details, p.category].join(' '));
const dataSize = (s: string) => s.match(/\b(\d+(?:\.\d+)?)\s*(gb|mb)\b/i);
const sizeMb = (s: string) => {
  const m = dataSize(s);
  return m ? Number(m[1]) * (m[2].toLowerCase() === 'gb' ? 1024 : 1) : undefined;
};
const isData = (p: CatalogPackage) => /internet|\bdata\b|\d\s*(gb|mb)\b|qanciye|\b[45]g\b|adsl|mifi/i.test(bundleText(p));
const isUnlimited = (p: CatalogPackage) => /unlimited|aan\s+kaa\s+(dhamaan|dhamaaneyn|dhamaane)|aan\s+kala\s+go/i.test(bundleText(p)) && isData(p) && !dataSize(bundleText(p));
const hoursOf = (s: string): number | undefined => {
  const t = clean(s);
  if (/isbuu[ck]|usbuuc|asbuuc|todd?obaad|weekly|\bweek\b/.test(t)) return 168;
  if (/bish[a-z]*\b|bil[l]?\b|monthly|\bmonth\b/.test(t)) return 720;
  const h = t.match(/\b(\d+)\s*(?:saac[a-z]*|hours?|hrs?|h)\b/);
  if (h) return Number(h[1]);
  const d = t.match(/\b(\d+)\s*(?:maali[nm][a-z]*|days?|d)\b/);
  return d ? Number(d[1]) * 24 : undefined;
};
const packageHours = (p: CatalogPackage) => hoursOf(p.validity) ?? hoursOf(p.name) ?? hoursOf(p.details);
const durationLabel = (h: number) => h === 24 ? '24 saac' : h >= 48 && h % 24 === 0 ? h / 24 + ' maalmood' : h + ' saac';
const displayName = (p: CatalogPackage) => {
  const size = dataSize(p.name + ' ' + p.details);
  const h = packageHours(p);
  if (size) return size[1] + size[2].toUpperCase() + (h ? ' (' + durationLabel(h) + ')' : '');
  if (h && isUnlimited(p)) return durationLabel(h) + (/ku\s*hadal|voice/i.test(bundleText(p)) ? ' internet iyo ku hadal' : ' internet');
  return p.name.trim() + (h ? ' (' + durationLabel(h) + ')' : '');
};
const lines = (rows: CatalogPackage[], showProvider = false) => rows.map(p => '• ' + price(p.price) + ' — ' + (showProvider ? p.provider + ': ' : '') + displayName(p)).join('\n');
const cheapest = (rows: CatalogPackage[]) => [...rows].sort((a,b) => a.price - b.price);
const pickProvider = (active: string[]) => 'Shirkaddee ayaad rabtaa: ' + active.join(', ') + '?';
const isCheap = (s: string) => /raqiis|jaban|qiimo\s+yara|cheap|affordable/.test(s);
const isGB = (s: string) => /\b(?:gb|mb)\b|\d\s*(?:gb|mb)\b|qanciye|gigabyte/.test(s);
const isUnlimitedQuestion = (s: string) => /unlimited|aan\s+(?:kaa\s+)?(?:dhamaan|dhamaane|goe|go)/.test(s);
const isInternet = (s: string) => /internet|intern[e]?t|\bdata\b|xirm[oa]|package/.test(s);
const isVoice = (s: string) => /ku\s*hadal|voice|daqiiqo|wicitaan/.test(s);
const isOrder = (s: string) => /dalab|lacag|payment|rasiid|iibs[oa]|dir[ty]|iibsan/.test(s);
const isHelp = (s: string) => /support|caawi|cilad|dhibaato|ma\s+dhicin|iima\s+dhicin|iga\s+go|la\s*iima\s*dirin|shaqeyn|shaqayn/.test(s);
const isGreeting = (s: string) => /^(?:asc|asalaamu calaykum|assalaamu calaykum|salaan|hello|hi|hey|haye|iska warran)[!?.\s]*$/.test(s);
const thanks = (s: string) => /^(?:mahadsanid|mahadsantahay|mahadsan tahay|thanks|thank you|jazaakallah|ok|okay|waa ok|waayahay)[!.\s]*$/.test(s);

export function parseChatBody(body: unknown): { message: string; history: ChatMessage[] } | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (typeof b.message !== 'string' || !b.message.trim() || b.message.length > 1000) return null;
  const history: ChatMessage[] = [];
  if (Array.isArray(b.history)) {
    for (const row of b.history.slice(-16)) {
      if (!row || typeof row !== 'object' || !['user', 'assistant'].includes(row.role) || typeof row.content !== 'string') continue;
      history.push({role: row.role, content: row.content.slice(0, 2400)});
    }
  }
  return { message: b.message.trim(), history };
}

export function answerChat(message: string, history: ChatMessage[], packages: CatalogPackage[], availableProviders: string[]): string {
  const s = clean(message);
  const active = availableProviders.filter(p => providers.includes(p));
  const previous = history.filter(m => m.role === 'user').map(m => clean(m.content)).reverse();
  const explicit = providerOf(s);
  const provider = explicit ?? previous.map(providerOf).find(Boolean);
  const picked = provider ? packages.filter(p => p.provider === provider) : packages;
  const exactDuration = hoursOf(s);
  const exactSize = sizeMb(s);
  const amount = s.match(/\$\s*(\d+(?:\.\d{1,2})?)|\b(\d+(?:\.\d{1,2})?)\s*(?:\$|dool[la]r|dollar|usd)(?![a-z0-9])|\b(0\.\d{1,2})\b/);
  const dollars = amount ? Number(amount[1] ?? amount[2] ?? amount[3]) : undefined;
  const budget = /igu filan|ka yar|ugu badnaan|haystaa|heystaa|hayaa|budget|miisaaniyad|under|less than/.test(s);

  if (isGreeting(s)) return 'Waad salaaman tahay! Ku soo dhawoow Al-islaam Data. Waxaan kaa caawin karaa xirmooyinka internet-ka iyo ku hadalka. ' + pickProvider(active);
  if (thanks(s)) return 'Adaa mudan! Haddii aad xirmo kale u baahato, waan kuu diyaar ahay.';
  if (isHelp(s) && (isOrder(s) || !isInternet(s))) return 'Waan ka xumahay arrintaas. Haddii dalabkaagu kuu imaan waayay, ka eeg Dalabyada app-ka ama la xiriir Support-ka. Fadlan ha soo dirin PIN-kaaga ama furaha sirta ah.';
  if (/sidee.*(?:iibs|dalb|bixi)|(?:iibs|dalb).*sidee|lacag.*(?:bixi|dir)|halkee.*iibs/.test(s)) return 'Bogga Hoyga ka dooro shirkadda, kadib nooca xirmada iyo xirmada aad rabto. Hubi lambarka loo dirayo iyo qiimaha ka hor intaadan xaqiijin lacag-bixinta.';
  if (/shirkad[a-z]*.*(?:heys|hays|hay|yaal|ji[r]|heli)|(?:shirkadaha|companies|providers)\s*\??$/.test(s) && !explicit) return 'Haa, waxaad Al-islaam Data ka helaysaa ' + active.join(', ') + '. Kee ayaad rabtaa?';
  if (provider && !active.includes(provider)) return provider + ' hadda kama muuqato shirkadaha firfircoon. ' + pickProvider(active);
  if (!provider) {
    if (isCheap(s)) {
      const hourOptions = packages.filter(p => isUnlimited(p) && [6,10,12].includes(packageHours(p) ?? 0));
      const labels = [...new Set(hourOptions.map(p => packageHours(p)!))].sort((a,b) => a-b).map(durationLabel);
      return 'Haa, waan haynaa xirmooyin qiimo jaban' + (labels.length ? ', sida ' + labels.join(', ') : '') + '. ' + pickProvider(active);
    }
    if (isInternet(s) || isGB(s) || isVoice(s) || exactDuration || dollars !== undefined) return 'Ku soo dhawoow Al-islaam Data! Haa, internet iyo ku hadal waad naga heli kartaa. ' + pickProvider(active);
    return 'Waxaan kaa caawin karaa xirmooyinka, qiimaha iyo habka wax loo iibsado. ' + pickProvider(active);
  }
  if (!picked.length) return 'Waan ka xumahay, xirmooyin firfircoon oo ' + provider + ' ah hadda ma helin. Mar kale hubi bogga shirkadda.';

  // A provider-only reply (e.g. "Somnet ayaan rabaa") inherits the last
  // customer question's intent, without trusting assistant text as catalog data.
  const providerOnly = !!explicit && !isGB(s) && !isCheap(s) && !isUnlimitedQuestion(s) && !isVoice(s) && !exactDuration && dollars === undefined && !/5g|adsl|mifi|kaafi|bulaal|anfac/.test(s);
  const carried = providerOnly ? previous.find(t => isGB(t) || isCheap(t) || isUnlimitedQuestion(t) || isVoice(t) || hoursOf(t)) ?? '' : '';
  const intent = carried || s;
  const duration = exactDuration ?? (carried ? hoursOf(carried) : undefined);
  const gb = isGB(intent) || (/ka badan|ka weyn|kuwo kale/.test(s) && previous.some(isGB));
  const unlimited = isUnlimitedQuestion(intent);
  const cheap = isCheap(intent);
  const voiceOnly = isVoice(intent) && !isInternet(intent) && !gb && !duration && !unlimited;
  const special = /\b(5g|adsl|mifi|kaafi|bulaal|anfac)\b/.exec(s)?.[1];

  let rows = picked;
  if (special) rows = rows.filter(p => bundleText(p).includes(special));
  else if (gb) rows = rows.filter(p => dataSize(bundleText(p)));
  else if (voiceOnly) rows = rows.filter(p => isVoice(bundleText(p)) && !isData(p));
  else if (duration || unlimited || cheap || providerOnly || isInternet(s)) rows = rows.filter(isData);
  if (unlimited) rows = rows.filter(isUnlimited);
  if (duration) rows = rows.filter(p => packageHours(p) === duration);
  if (exactSize !== undefined) rows = rows.filter(p => Math.abs((sizeMb(bundleText(p)) ?? -1) - exactSize) < 0.01);
  if (dollars !== undefined) rows = rows.filter(p => budget ? p.price <= dollars : Math.abs(p.price - dollars) < 0.005);

  if (!rows.length) return 'Hadda ma hayo xirmo ' + provider + ' ah oo si sax ah ugu dhiganta waxa aad codsatay. Ma rabtaa inaan kuu sheego xirmooyinka kale ee diyaar ah?';
  if (duration || exactSize !== undefined || dollars !== undefined || special || voiceOnly) {
    const selected = cheapest(rows).slice(0, 5);
    return 'Haa, ' + provider + ' waa diyaar:\n' + lines(selected) + '\n\nMa rabtaa xirmo kale?';
  }
  if (gb) {
    const sorted = cheapest(rows);
    const more = /ka badan|ka weyn|kuwo kale/.test(s);
    const selected = more && sorted.length > 4 ? sorted.slice(4, 8) : sorted.slice(0, 4);
    return 'Haa, xirmooyinka GB-ga ee ' + provider + ' waa diyaar:\n' + lines(selected) + '\n\n' + (more ? 'Kee ayaad rabtaa?' : 'Ma rabtaa GB ka badan?');
  }
  if (cheap || unlimited || providerOnly || isInternet(s)) {
    const hourRows = cheapest(rows.filter(p => isUnlimited(p) && (packageHours(p) ?? 999) <= 24));
    const uniqueHours = hourRows.filter((p,i) => hourRows.findIndex(q => packageHours(q) === packageHours(p)) === i);
    const shown = uniqueHours.length ? uniqueHours.slice(0, 4) : cheapest(rows).slice(0, 4);
    return 'Waa diyaar! Xirmooyinka ' + provider + ' ee ' + (cheap ? 'qiimaha jaban' : 'internet-ka') + ':\n' + lines(shown) + '\n\nMa rabtaa xirmo GB ah mise mid toddobaadle ah?';
  }
  return 'Waxaan kuu heli karaa xirmooyinka ' + provider + '. Ma rabtaa internet saacado ah, GB, ku hadal mise xirmo toddobaadle ah?';
}

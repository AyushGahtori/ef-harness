/**
 * What the owner's words raise. A topic is raised by words that can only mean it, never by one word with other
 * meanings: "a message on top of the cake" is not e-mail, "the rest" is not a REST API, "data.entities" is not the owner.
 */

/** An option's own explanation "( ... )" is EF's text, not the owner's. */
export function ownWords(text: string): string {
  return text.replace(/\([^)]*\)/g, " ");
}

const CHANNEL = "(?:e-?mails?|sms|texts?(?![\\s-]*(?:box|field|area|size|colou?r|on\\b))|text messages?|notifications?|messaging|reminders?|newsletters?)";

const NO_MESSAGING_RE = new RegExp(
  "\\b(?:no|without|don['’]?t (?:send|need|want|use|do)|do(?:es)? not (?:send|need|want|use|do)|doesn['’]?t (?:send|need|want|use)|" +
    "never send|not (?:sending|going to send)|won['’]?t (?:send|need))\\b(?:\\s+(?:any|an?|the|automatic|them|out)){0,2}\\s+" +
    CHANNEL +
    "|\\b(?:don['’]?t|do not|never|no need to) (?:e-?mail|text|notify|message) (?:anyone|anybody|customers?|them|people)\\b" +
    "|\\b(?:e-?mails?|sms|texts|notifications?|reminders?)(?: or (?:texts|sms))? (?:are |is )?(?:not needed|not required|unnecessary)\\b",
  "i",
);

const MESSAGING_RE = new RegExp(
  "\\b(?:sms|text messages?|messaging|newsletters?|whatsapp|smtp|otp|one-time codes?|inbox|chat(?:s|ting)?|notif(?:y|ies|ied|ications?)|reminders?)\\b" +
    "|\\b(?:send|sends|sending|sent|receive|receives)\\b[^.!?]{0,40}\\b(?:e-?mails?|a text|texts|alerts?|confirmations?|messages? to)\\b" +
    "|\\b(?:get|gets)\\b[^.!?]{0,20}\\b(?:an? e-?mail|e-?mails|a text|texts|alerts?)\\b" +
    "|\\b(?:by|via) (?:e-?mail|text|sms)\\b|\\be-?mails? (?:me|us|them|him|her|when|customers?|the (?:customer|owner|client)|confirmations?|receipts?|updates?|alerts?)\\b" +
    "|\\btext (?:me|us|them|him|her|customers?|the customer)\\b|\\b(?:remind|alert)s? (?:me|us|them|him|her|the|customers?|people|users?)\\b" +
    "|\\bmessages? (?:each other|one another|between)\\b",
  "i",
);

export type TopicStance = "raised" | "denied" | "none";

/** E-mails, texts and alerts, read sentence by sentence: the last thing the owner said about them stands. */
export function messagingStance(text: string): TopicStance {
  let stance: TopicStance = "none";
  for (const clause of ownWords(text).split(/[.!?;\n]+|\bbut\b/i)) {
    if (NO_MESSAGING_RE.test(clause)) stance = "denied";
    else if (MESSAGING_RE.test(clause)) stance = "raised";
  }
  return stance;
}

const NO_ONLINE_PAYMENT_RE =
  /\b(?:no|without|not? (?:need|want|take|use)|don['’]?t (?:need|want|take|use)|do not (?:need|want|take|use)) (?:any )?(?:online |card |digital |in-app )?(?:payments?|checkout|billing)\b|\b(?:pay(?:s|ing|ment)?|paid)\b[^.!?;]{0,30}\b(?:in (?:the|our|my) (?:shop|store|bakery|caf[eé]|restaurant|salon)|at the (?:counter|till|shop|door)|in cash|in person|on (?:pick-?up|collection|delivery)|when (?:they|you|i|we|he|she|people|customers) (?:pick|collect|come))\b|\bcash only\b|\bnothing is (?:paid|sold)\b/i;
const ONLINE_PAYMENT_RE = /\b(?:pay(?:s|ing|ments?)? (?:directly |right )?(?:in|inside|through|via|within) (?:the |my |our )?(?:app|website|site|web page)|in-app payments?|pay(?:s|ing|ments?)? online|online payments?|card payments?|credit cards?|stripe|paypal|subscriptions?|buy now)\b/i;

/** Paying inside the app: "they pay in the shop" and "no online payment" end every point about cards and refunds. */
export function onlinePaymentStance(text: string): TopicStance {
  let stance: TopicStance = "none";
  for (const clause of ownWords(text).split(/[.!?;\n]+|\bbut\b/i)) {
    if (NO_ONLINE_PAYMENT_RE.test(clause)) stance = "denied";
    else if (ONLINE_PAYMENT_RE.test(clause)) stance = "raised";
  }
  return stance;
}

/** "Order them by date" sorts, and "things to buy" is a shopping list: neither means that the app sells something. */
const NOT_SELLING_RE =
  /\border(?:s|ed|ing)? (?:(?:them|it|these|those)\b|the \w+ by\b)|\b(?:in|into) (?:(?:the|alphabetical|date|reverse|any|some|a) ){0,2}order\b|\b(?:things?|stuff|items?|what|something|anything|groceries|food)\b[^.!?;,]{0,30}?\bto (?:buy|order)\b|\b(?:i|we) (?:\w+ )?(?:need|needs|have|want|forget|forgot|remember)s? to (?:buy|order)\b|\bshopping lists?\b[^.!?;]*/gi;

export function withoutShoppingAndSorting(text: string): string {
  return text.replace(NOT_SELLING_RE, " ");
}

/** The app sells or charges something: only then is the person asked how people pay. */
export const SELLS_RE =
  /\b(?:pay(?:s|ing|ments?)?|paid|price[sd]?|pricing|sell(?:s|ing)?|for sale|buy(?:s|ing|er|ers)?|purchas\w*|(?<!in )orders?(?! (?:by|of)\b)|charg(?:e|es|ing)(?! (?:my|the|a) (?:phone|battery))|checkout|invoic\w*|billing|subscri\w*|fees?|tickets? (?:for|to)|donat\w*|deposits?)\b/i;

/** The one plain question about money: how people pay. Only "online" opens the points about paying in the app. */
export const HOW_PAID = "money.how_paid";

/**
 * Topics whose questions the model's guess alone must not open: the person's words have to name them too. Read only when
 * the words can be read; for another language that could not be translated the guess stands.
 */
export const GUESS_NEEDS_WORDS: Readonly<Record<string, (said: string) => boolean>> = {
  api: (said) => API_RE.test(said),
  "ai-llm": (said) => /\b(?:ai|a\.i\.|artificial intelligence|chat ?gpt|llm|chat ?bot|assistant that|summari[sz]\w*|transcri\w*|recogni[sz]\w*|generat\w* (?:text|images?|pictures?|descriptions?)|writes? (?:it|them|texts?|descriptions?) for (?:me|us))\b/i.test(said),
  cli: (said) => /\b(?:cli|command[- ]line|terminal|console (?:app|tool)|shell script)\b/i.test(said),
  "privacy-scale-obs": (said) => PRIVACY_RE.test(said) || !isSmallLocalApp(said),
  notifications: (said) => messagingStance(said) === "raised" || /\b(?:let(?:s|ting)? (?:\w+ ){1,2}know|tell(?:s|ing)? (?:me|us|them|people|customers?)|inform\w*|alerts?)\b/i.test(said),
  mobile: (said) => NATIVE_RE.test(said),
  native_mobile: (said) => NATIVE_RE.test(said),
  desktop: (said) => /\b(?:electron|tauri|desktop app)\b/i.test(said),
  "browser-extension": (said) => /\b(?:browser extension|chrome extension|manifest v3|mv3)\b/i.test(said),
};

const NATIVE_RE = /\bnative (?:ios|android|mobile)|react native|flutter|expo\b/i;

/** Points only a programmer can decide: EF chooses them and lists them in plain words, it never asks. */
export const PROGRAMMER_POINTS: ReadonlySet<string> = new Set([
  "auth.session", "auth.tenant_isolation", "data.seed", "data.storage.engine", "constraints.stack_preferences",
  "ai.output_ux", "ai.eval_fallback", "privacy.audit_log", "privacy.cache_freshness", "privacy.worker_retries",
  "privacy.region_latency", "privacy.telemetry", "billing.checkout_flow", "billing.fulfillment_authority",
  "billing.currency_rounding", "billing.key_isolation",
]);

/** Someone who names the technology can decide it, so those words put the point back to them. */
export const NAMES_TECHNOLOGY_RE =
  /\b(?:postgres\w*|mysql|sqlite|mongo\w*|firebase|supabase|prisma|drizzle|redis|next\.?js|react|vue|svelte|angular|django|fastapi|rails|laravel|express)\b/i;

export const OPENING_HOURS = "time.opening_hours";

/** To book, as a verb: "the books in my library" and "the title of the book a friend has" are no bookings. */
export const BOOK_VERB =
  "(?<!\\b(?:the|a|an|my|our|your|their|his|her|each|every|which|this|that|of|one) )book(?:s|ing)?(?=\\s+(?:a|an|in\\b(?!\\s+(?:a|an|the|my|our)\\b)|their|my|the|us|me|one|appointments?|tables?|rooms?|slots?|lessons?|classes)\\b)";
const TAKES_BOOKINGS_RE = new RegExp(`\\b(?:bookings?|appointments?|reservations?|reserv(?:e|es|ing)|${BOOK_VERB})\\b`, "i");
const NAMES_HOURS_RE =
  /\bopen(?:ing)? (?:hours?|times?)\b|\bopen (?:from|on|every|daily)\b|\b(?:mon|tues?|wednes|thurs?|fri|satur|sun)days?\b|\b\d{1,2}(?::\d{2})? ?(?:am|pm|o['’]clock)\b|\bfrom \d{1,2}(?::\d{2})? (?:to|until|till) \d{1,2}\b/i;

/** People book something and nobody has said when the place is open: that changes which times can be picked. */
export function asksOpeningHours(said: string): boolean {
  const words = ownWords(said);
  return TAKES_BOOKINGS_RE.test(words) && !NAMES_HOURS_RE.test(words);
}

/** People in other places, so their clocks differ. */
const FAR_APART_RE = /\b(?:time ?zones?|abroad|overseas|world ?wide|international\w*|(?:other|several|different|many) countries|around the world)\b/i;

/** An app for one place runs on that place's clock: nobody has to be asked about time zones. */
export function runsOnOneClock(said: string): boolean {
  return isSmallLocalApp(said) && !FAR_APART_RE.test(ownWords(said));
}

export const AUTH_RE =
  /\b(?:sign[- ]?(?:up|in)|signup|signin|log[- ]?(?:in|on)|(?:signs|logs|signing|logging|signed|logged) in(?! (?:a|an|the|my|our|one)\b)|login|authenticat\w*|authoriz\w*|authn|authz|oauth|sso|otp|passwords?|magic links?|(?:user|customer|member|staff|admin|their own) accounts?|accounts? (?:for|with)|create (?:an )?accounts?|(?:user|admin|owner|staff) roles?|roles and permissions|permissions?)\b/i;

export const NO_AUTH_RE =
  /\b(?:no|without|don['’]?t (?:need|want|use|have)|do(?:es)? not (?:need|want|use|have)|doesn['’]?t (?:need|want|use|have)|not? (?:need|want))\b(?:\s+(?:any|an?|the|separate|user|customer|member)){0,2}\s+(?:log[- ]?ins?|sign[- ]?(?:in|up)s?|auth(?:entication|orization)?|accounts?|passwords?)\b|\b(?:user |customer |member )?(?:accounts?|log[- ]?ins?|sign[- ]?(?:in|up)s?|passwords?|authentication)\s+(?:are |is )?(?:not needed|not required|unnecessary)\b/i;

const AUTH_DENIAL_SUBSET_RE =
  /\b(?:for (?:customers?|visitors?|guests?|buyers?|clients?|others|browsing|viewing|reading)|(?:customers?|visitors?|guests?|others|people(?:\s+who\s+\w+|\s+(?:order|book|buy|shop)\w*)?)\b[^.!?;,\n]{0,35}\b(?:need no|don['’]?t need|do not need|without)\b)/i;

/** Sign-in and accounts, read clause by clause: "no user accounts needed" ends the auth pack until the owner says otherwise. */
export function authStance(text: string): TopicStance {
  let stance: TopicStance = "none";
  for (const clause of ownWords(text).split(/[.!?;\n]+|\bbut\b/i)) {
    if (NO_AUTH_RE.test(clause)) {
      if (!AUTH_DENIAL_SUBSET_RE.test(clause)) stance = "denied";
    } else if (AUTH_RE.test(clause)) {
      stance = "raised";
    }
  }
  return stance;
}

export const PRIVACY_RE =
  /\b(?:privacy(?! (?:hedge|screen|fence|film|glass))|personal (?:data|information|details)|data protection|gdpr|ccpa|hipaa|erasure|consent|delete (?:my|their) (?:data|account|details)|moderat\w*|report (?:abuse|users?|posts?|a (?:user|post))|block (?:users?|people)|abuse|rate[- ]?limit\w*|medical|patients?|health (?:data|records?|information))\b/i;

export const API_RE = /\b(?:apis?|endpoints?|restful|graphql|webhooks?)\b/i;

/** Data a law treats specially. Names and phone numbers for an order list are not this. */
export const REGULATED_DATA_RE =
  /\b(?:gdpr|ccpa|hipaa|medical|patients?|health (?:data|records?|information)|diagnos\w*|child(?:ren)?|kids?|minors|students?|passports?|national id|social security|biometrics?|fingerprints?|criminal|salar(?:y|ies)|bank (?:details|accounts?)|credit scores?)\b/i;

export const PERSONAL_DETAILS_RE = /\b(?:names?|e-?mails?|phones?|address\w*|customers?|clients?|members?|guests?|contacts?)\b/i;

/** An app for many organisations, or one put on the internet, is not a local app for one person or one shop. */
const BIGGER_APP_RE =
  /\b(?:multi[- ]?tenant|tenants?|b2b|saas|enterprise|organi[sz]ations|workspaces|company accounts?|(?:many|multiple|several|other) (?:shops|businesses|companies|stores|clinics|schools|teams|branches)|(?:hosted|hosting|deploy\w*) (?:it )?(?:online|in the cloud|on the (?:web|internet))|public website|vercel|netlify)\b/i;

export function isSmallLocalApp(text: string): boolean {
  return !BIGGER_APP_RE.test(ownWords(text));
}

const MESSAGING_UPKEEP_RE = /\b(?:unsubscribe|opt[- ]?out|marketing|newsletters?|bounces?|undeliver\w*|retr(?:y|ies)|dead[- ]?letter\w*|spam|rate[- ]?limit\w*)\b/i;

/**
 * Upkeep points of a large service (privacy law, dead letters, spam limits). A small local app is not asked them, and
 * nothing is added for them, until the owner's words raise them.
 */
export function isUpkeepPointNotRaised(criterionId: string, text: string): boolean {
  if (!isSmallLocalApp(text)) return false;
  const said = ownWords(text);
  if (/^privacy\./.test(criterionId) && criterionId !== "privacy.class") return !PRIVACY_RE.test(said);
  if (/^messaging\.(?:opt_out|delivery_failure|rate_limits)$/.test(criterionId)) return !MESSAGING_UPKEEP_RE.test(said);
  return false;
}

const REST_OF_IT = "(?:the rest|everything(?: else)?|anything else|all (?:the )?(?:rest|others?|remaining)|the (?:others|other (?:ones|points|questions)|remaining (?:ones|points|questions)))";
const DELEGATE_REST_RE = new RegExp(
  "\\b(?:pick|choose|decide|use|go with|take)\\b[^.!?;]{0,50}\\b(?:defaults?|recommended|sensible|yourself)\\b[^.!?;]{0,30}\\b" + REST_OF_IT + "\\b" +
    "|\\b(?:pick|choose|decide)\\b (?:for me )?(?:on )?" + REST_OF_IT + "\\b" +
    "|\\b" + REST_OF_IT + "\\b[^.!?;]{0,30}\\b(?:up to you|you (?:can )?(?:pick|choose|decide)|(?:use|pick|go with) (?:the |your )?(?:defaults?|recommended|sensible))" +
    "|\\b(?:pick|choose|use|go with) (?:just |the |some |your )?(?:(?:sensible|simple|recommended|standard) ){1,2}defaults?(?=\\s*(?:[.!,;]|$|\\band\\b))",
  "i",
);

/** "Don't pick them for me" and "I will choose the rest" keep the points with the owner. */
const KEEPS_IT_RE = /\b(?:don['’]?t|do not|never|not to)\b[^,]{0,20}\b(?:pick|choose|decide|use)\b|\bI(?:['’](?:ll|d like to)| will| want to| would like to| can| shall)? (?:pick|choose|decide)\b/i;

/** "Just pick sensible simple defaults for the rest": everything still open is settled, and not asked again. */
export function delegatesTheRest(text: string): boolean {
  return ownWords(text)
    .split(/[.!?;\n]+/)
    .some((sentence) => DELEGATE_REST_RE.test(sentence) && !KEEPS_IT_RE.test(sentence));
}

/** Points no default can stand in for: only the owner knows what the app is. */
export const NEVER_DEFAULTED: ReadonlySet<string> = new Set(["product.purpose", "product.audience", "workflows.primary"]);

/** A statement that the others see the same things: what the person said, and nothing has to be asked. */
const ALL_SEE_RE =
  /(?<!\bnot )\b(?:everyone|everybody|all of us|we all|each of us|they all)\s+(?:(?:can|should|may|will)\s+)?(?:also\s+)?(?:see|sees|view|views)\s+(?:(?:all|the whole|the full|the complete|the same|one shared)\s+(?:of\s+)?(?:(?:the|our|their|these|those)\s+)?(?:(?:\w+\s+)?(?:orders?|bookings?|reservations?|entries)\b|lists?\b(?!\s+of\b))|(?:each other|everyone|everybody)['’]?s?\b|everything(?=\s*(?:[.!?,;]|$)))|\bsees? (?:each other|one another)['’]?s\b/i;

const ORDERS = `(?<!\\b(?:not|cannot|never|can['’]t|don['’]t) )(?:order(?:s|ing)?(?!\\s+(?:them|it|these|those|by|of)\\b)|reserv(?:e|es|ing)|${BOOK_VERB})`;
/** Customers and the like are not the person's own household: what they send in is for the person to handle. */
const OUTSIDERS_ORDER_RE = new RegExp(`\\b(?:customers?|clients?|visitors?|guests?)\\b[^.!?]{0,80}\\b(?:${ORDERS}|buy(?:s|ing)?\\b)`, "i");
const SOME_ORDER_RE = new RegExp(`\\b(?:people|we|they|everyone|family|friends|colleagues|staff|team|members?)\\b[^.!?]{0,80}\\b${ORDERS}`, "i");
/** The person speaks as the one who takes the orders. */
const TAKES_THEM_RE =
  /\b(?:i|we|the owner) (?:(?:can|will|then) )?(?:see|sees|get|gets|check|checks|manage|manages|mark|marks|has|have|keep|keeps)\b[^.!?]{0,40}\b(?:orders?|bookings?|reservations?|appointments?)\b|\b(?:my|our) (?:(?:small|little|own) )?(?:shop|store|bakery|caf[eé]|restaurant|salon|business|studio|practice|stall|farm)\b|\b(?:i|we) sell\b|\bthe owner\b/i;
const NO_ACCOUNT_RE =
  /\b(?:without (?:(?:an?|any|having|needing|creating|making) )*(?:accounts?|sign(?:ing)?[- ]?(?:in|up)|log(?:ging)?[- ]?in)|no accounts? (?:needed|required)|need(?:s)? no (?:account|sign[- ]?in)|(?:do not|don['’]?t|never) (?:need|have) (?:to )?(?:(?:create|make) )?(?:an? )?(?:account|sign[- ]?(?:in|up)|log[- ]?in))\b/i;

/**
 * Who sees what others send in. "shared": the person said everyone does. "owner": outsiders order or book and the person
 * handles it. "open": people order and neither was said, so it is asked. "none": nobody orders or books.
 */
export function whoSees(text: string): "shared" | "owner" | "open" | "none" {
  const said = ownWords(text);
  if (ALL_SEE_RE.test(said)) return "shared";
  const some = SOME_ORDER_RE.test(said);
  if (OUTSIDERS_ORDER_RE.test(said) || (some && TAKES_THEM_RE.test(said))) return "owner";
  return some ? "open" : "none";
}

/** Customers order or book with no account of their own. */
export function ordersWithoutAccount(text: string): boolean {
  return NO_ACCOUNT_RE.test(ownWords(text));
}

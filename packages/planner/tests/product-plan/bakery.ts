// Test fixture: a small bakery, written for these tests.
export const BAKERY_WORDS =
  "An app for my small bakery. Customers should see our breads and cakes with prices and order them for pickup. I want to see the orders and mark them as ready. They pay in the shop. No online payment. Customers do not need an account.";

/** A plan that passes every check. `cited` are the decision ids it must cite. */
export function bakeryPlan(cited: readonly string[] = ["D1"]) {
  const basis = [...cited];
  return {
    problem: "Customers cannot see what the bakery sells or order ahead.",
    success: "A customer orders bread for pickup and the owner marks it ready.",
    managed_by: ["owner"],
    actors: [
      { name: "customer", wants: "to order bread and pick it up", signs_in: false },
      { name: "owner", wants: "to see the orders and get them ready", signs_in: true },
    ],
    patterns: [
      { pattern: "Show an order number after ordering", mistake: "No proof that the order arrived", use: "now", reason: "The customer says the number at the counter", source: "general_knowledge" },
    ],
    capabilities: [
      {
        id: "CAP-see-products",
        title: "See breads and cakes",
        actor: "customer",
        story: "Customers see breads and cakes with their prices.",
        priority: "must",
        reason: "Nothing can be ordered without it",
        basis,
        acceptance: [
          { given: "the shop has products", when: "a customer opens the app", then: "each bread and cake is shown with its price in euros" },
          { given: "a product was removed", when: "a customer opens the app", then: "it is no longer shown" },
        ],
        failure_cases: [{ goes_wrong: "the products cannot be loaded", sees: "a message and a button to try again" }],
      },
      {
        id: "CAP-place-order",
        title: "Order for pickup",
        actor: "customer",
        story: "A customer picks products and a pickup time and gets an order number.",
        priority: "must",
        reason: "The point of the app",
        basis,
        acceptance: [
          { given: "bread is offered", when: "a customer orders two loaves for Friday", then: "they see an order number" },
          { given: "nothing is picked", when: "they press order", then: "they see that they must pick something" },
        ],
        failure_cases: [{ goes_wrong: "the order cannot be saved", sees: "their choices are still there and a message says to try again" }],
      },
      {
        id: "CAP-mark-ready",
        title: "Mark orders ready",
        actor: "owner",
        story: "The owner sees the orders and marks one as ready.",
        priority: "must",
        reason: "The owner asked for it",
        basis,
        acceptance: [
          { given: "an order arrived", when: "the owner opens the orders page", then: "they see the order with its number and pickup time" },
          { given: "the order is baked", when: "the owner marks it ready", then: "it is shown as ready" },
        ],
        failure_cases: [{ goes_wrong: "the order was already cancelled", sees: "that it cannot be marked ready" }],
      },
      { id: "CAP-order-history", title: "Look up older orders", actor: "owner", story: "The owner looks up orders from earlier days.", priority: "later", reason: "Today's orders are enough to start; worth it when customers ask about an old one", basis: ["proposed"], acceptance: [], failure_cases: [] },
      { id: "CAP-pay-online", title: "Pay in the app", actor: "customer", story: "A customer pays when ordering.", priority: "no", reason: "They pay in the shop", basis, acceptance: [], failure_cases: [] },
    ],
    permissions: [
      { actor: "customer", capability: "CAP-see-products", action: "see", object: "products and prices", allowed: true, reaches: "shared_view", basis },
      { actor: "customer", capability: "CAP-place-order", action: "place", object: "an order", allowed: true, reaches: "own", basis },
      { actor: "customer", action: "change", object: "products", allowed: false, basis: ["proposed"] },
      { actor: "owner", capability: "CAP-mark-ready", action: "see and mark", object: "orders", allowed: true, reaches: "others", basis },
    ],
    lifecycles: [
      {
        thing: "order",
        states: ["received", "ready", "collected"],
        moves: [
          { from: "received", to: "ready", actor: "owner" },
          { from: "ready", to: "collected", actor: "owner" },
        ],
        basis,
      },
    ],
    rules: [{ id: "RULE-pay-in-shop", text: "There is no online payment in the app.", holds_by: "leaving_out", basis }],
    assumptions: [{ text: "Any pickup time in opening hours is possible", why: "No limit was named", if_wrong: "Times need slots with a maximum" }],
    settled_conflicts: [],
  };
}

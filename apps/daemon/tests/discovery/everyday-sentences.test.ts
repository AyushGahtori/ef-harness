// covers: AREA-DISCOVERY — everyday sentences raise paying, booking, sign-in, messages and privacy only when they mean them
import { describe, expect, it } from "vitest";
import { asksHowPaid, raisedGate } from "../../src/discovery/discovery-catalog.js";
import { asksOpeningHours, AUTH_RE, messagingStance, onlinePaymentStance, ownWords, PRIVACY_RE, whoSees } from "../../src/discovery/topic-signals.js";

const TOPICS = {
  paying: (said: string) => asksHowPaid(said, true, false) || onlinePaymentStance(said) === "raised",
  booking: (said: string) => asksOpeningHours(said) || raisedGate("time.jobs_and_zones", said.concat(" A public website."))?.raised === true,
  "sign-in": (said: string) => AUTH_RE.test(ownWords(said)),
  messages: (said: string) => messagingStance(said) === "raised",
  privacy: (said: string) => PRIVACY_RE.test(ownWords(said)),
};

const SENTENCES: readonly (readonly [keyof typeof TOPICS, boolean, string])[] = [
  ["paying", false, "I want to order them by how much I like them."],
  ["paying", false, "A shopping list for my family where everyone adds things to buy."],
  ["paying", false, "A list of what we need to buy this week."],
  ["paying", false, "Show my tasks in the order I added them."],
  ["paying", false, "I put the chapters in order and tick them off."],
  ["paying", false, "Sort the films by year, in alphabetical order."],
  ["paying", false, "We order the songs by name."],
  ["paying", false, "I forget to buy milk, so remember it for me."],
  ["paying", true, "Customers order cakes and pick them up."],
  ["paying", true, "People can buy our jam from the app."],
  ["paying", true, "We sell bread and cakes."],
  ["paying", true, "Each ticket to the concert has a price."],
  ["paying", true, "Guests pay online when they order."],
  ["booking", false, "A list of the books in my library."],
  ["booking", false, "I write down which book I lent to whom."],
  ["booking", false, "My books on the shelf, with a note on each."],
  ["booking", false, "Keep the title of the book a friend borrowed."],
  ["booking", true, "Clients book an appointment with me."],
  ["booking", true, "Guests can book a table for the evening."],
  ["booking", true, "People book in for a lesson."],
  ["booking", true, "I take reservations for the two rooms."],
  ["sign-in", false, "My role is to water the plants."],
  ["sign-in", false, "I count the sign posts along the path."],
  ["sign-in", false, "The accountant wants a yearly total."],
  ["sign-in", true, "Members sign in with a password."],
  ["sign-in", true, "Each user logs in and sees their own things."],
  ["messages", false, "Each cake has a message written on top."],
  ["messages", false, "A text box for notes about each plant."],
  ["messages", false, "We send no e-mails at all."],
  ["messages", true, "Send me an email when someone orders."],
  ["messages", true, "Remind people the day before."],
  ["privacy", false, "A photo of the privacy hedge in my garden."],
  ["privacy", false, "I keep my own recipes."],
  ["privacy", true, "We keep medical records of each patient."],
  ["privacy", true, "People can ask us to delete their data."],
];

describe("everyday sentences", () => {
  it.each(SENTENCES)("%s is %s for: %s", (topic, raised, said) => {
    expect(TOPICS[topic](said)).toBe(raised);
  });

  it("knows who sees what from what was said", () => {
    expect(whoSees("The people in my family add things to buy, and everyone sees the whole list")).toBe("shared");
    expect(whoSees("People order their lunch and everyone can see all the orders")).toBe("shared");
    expect(whoSees("A shop where people order without an account and the owner has a list of orders")).toBe("owner");
    expect(whoSees("Customers book an appointment. Everyone can see all our prices.")).toBe("owner");
    expect(whoSees("People order their lunch.")).toBe("open");
    // "Others order or book with you" is only said where it is so.
    expect(whoSees("It is my shop. Customers cannot order in the app, they only look.")).toBe("none");
    expect(whoSees("A to-do list where I order them by date.")).toBe("none");
  });
});

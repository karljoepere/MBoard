/**
 * Settings › Help (M12c, owner's site sweep): short guides written from the real UI. Static content
 * in the repository (no CMS, no migration), English, at most about 120 words per guide; the unit
 * test checks the length and that every guide is plain text. Explanations that used to sit under
 * the page titles live here now.
 */
export type HelpBlock =
  { kind: "paragraph"; text: string } | { kind: "list"; items: readonly string[] };

export type HelpGuide = {
  id: string;
  title: string;
  blocks: readonly HelpBlock[];
};

const p = (text: string): HelpBlock => ({ kind: "paragraph", text });
const list = (...items: string[]): HelpBlock => ({ kind: "list", items });

export const HELP_GUIDES: readonly HelpGuide[] = [
  {
    id: "car-and-odometer",
    title: "Your car and its odometer",
    blocks: [
      p(
        "Without BMW CarData, record the odometer from time to time: Update on the Overview's odometer card, Record odometer in Quick actions, or My Garage. Schedules, tire distance and Cost per km use the newest reading. Times are Tallinn time."
      ),
      p(
        "A wrong reading? In My Garage › Odometer history open the reading's three-dot menu and choose “Mark as wrong”. It stays in the list but isn't used any more, and later readings that didn't fit because of it are checked again. You can restore it."
      ),
      p(
        "Archiving a car hides it from the dashboard and keeps its history. “Restore vehicle” in My Garage brings it back; a BMW connection then needs a new sign-in."
      )
    ]
  },
  {
    id: "logging-a-service",
    title: "Logging a service",
    blocks: [
      p(
        "At a workshop: open Log maintenance, add one work item per job and link each to its schedule. Tick “Record the payment for this visit as one expense” for the invoice. Review shows which schedules will be reset before you save."
      ),
      p(
        "Doing it yourself with parts bought earlier: log the work the same way. Record the parts as an expense linked to that service event, or include them in the service's payment."
      ),
      list(
        "Only performed work linked to a schedule resets it. Free-text work and items marked not performed don't.",
        "An issue or task that the service fixed: open it on Maintenance, press Close and choose the event under “Resolved by service event”."
      )
    ]
  },
  {
    id: "schedules-issues-tasks",
    title: "Schedules versus issues and tasks",
    blocks: [
      p(
        "A schedule is work that repeats by distance, time or both, such as an oil service. Maintenance shows when it is due, and logging the work resets it."
      ),
      p(
        "An issue is something wrong with the car; a task is a one-off job you plan. Both have a priority and an optional deadline and estimate. The estimate is for planning and never counts as an expense."
      ),
      p(
        "Don't create a task for something a schedule already tracks: the schedule tells you when it is due."
      )
    ]
  },
  {
    id: "expenses",
    title: "Expenses",
    blocks: [
      p(
        "Add an expense from Expenses, History or Quick actions: parts, insurance, tax or any other cost, one per payment, in a category. Leave the amount empty if you don't know it; it stays unknown and is never counted as €0. Tick “Approximate amount” for an estimate of what you paid: it counts and shows ≈."
      ),
      p(
        "Cost of ownership adds the purchase price to your recorded costs. Average per month and Cost per km use only what you have recorded, refuels included. Add insurance, tax and fees as expenses, approximate if needed, to make them complete. Cost per km needs the odometer at purchase in My Garage."
      )
    ]
  },
  {
    id: "refuels",
    title: "Refuels",
    blocks: [
      p(
        "Add a refuel on the Fuel page or from Quick actions: the station, grade, litres and the total you paid. MBoard works out the price per litre."
      ),
      p(
        "For a car that gets no BMW data, you can add the odometer in the same form; it becomes one of the car's readings. Editing a refuel doesn't offer the field, and deleting a refuel keeps the reading: correct it in My Garage › Odometer history."
      ),
      p(
        "Each refuel is also an expense in the Fuel category. Refuels are listed only on the Fuel page, not in History. The average price is weighted by litres: the total paid divided by all the litres."
      )
    ]
  },
  {
    id: "wheels-and-tires",
    title: "Wheels and tires",
    blocks: [
      p(
        "A tire set is mounted on a wheel set. Add both on Wheels & Tires, then use Switch tires (also in Quick actions) when you change sets: choose the set going on, the date and the odometer, and optionally the fitting cost as an expense."
      ),
      p(
        "One set of wheels for summer and winter tires? Add the other tires without wheels. Switch tires then fits them onto the wheels on the car, and the old tires become Not mounted on wheels."
      ),
      p(
        "Distance follows the tires: each set counts the kilometres it was on the car. When a set was used before you recorded it, its distance says “Earlier use not recorded”. Change wheels moves the tires on the car to other wheels."
      )
    ]
  },
  {
    id: "modifications",
    title: "Modifications",
    blocks: [
      p(
        "A modification is a part fitted to the car, one record per purchase. Each has one of nine categories with its own icon: Exhaust, Suspension, Brakes, Intake and engine, Wheels and hubs, Exterior, Interior, Electronics and coding, and Other."
      ),
      p(
        "Add photos and PDFs and up to ten fields of your own. Its cost is the sum of the expenses linked to it: choose the modification in the expense form. When you take a part off, use Mark as removed; a modification with expenses or files can't be deleted. Wheel sets stay in Wheels & Tires."
      )
    ]
  },
  {
    id: "factory-specification",
    title: "Factory specification",
    blocks: [
      p(
        "Fill it in by hand with Edit. Add several reads option codes from a pasted list and shows them before saving. You can also upload a picture of your car: PNG or WebP with a transparent background."
      ),
      p(
        "Or sign in to the MyBMW web portal, open BMW CarData, download the CarData archive and import it on Factory Specification."
      ),
      p(
        "MBoard shows what will change before anything is saved. It reads only the VIN, the basic vehicle data and the BMW image, and doesn't keep the file. The archive's VIN must match the car's. An import doesn't replace your own entries or your own picture."
      )
    ]
  },
  {
    id: "gallery-and-sharing",
    title: "Gallery and sharing",
    blocks: [
      p(
        "Upload JPEG, PNG or WebP photos (iPhone HEIC photos must be exported as JPEG first). Photos sort by the date they were taken. A photo can be in several albums; deleting an album keeps its photos."
      ),
      p(
        "Settings › Sharing creates a read-only guest link to one car for 1, 7 or 30 days, for example for a buyer. By default a guest sees the summary with the VIN, history, maintenance, modifications, wheels and tires and the factory specification; costs, documents, albums and photo places only when you choose them. Revoke a link to close it at once."
      )
    ]
  },
  {
    id: "bmw-connection",
    title: "BMW connection",
    blocks: [
      p(
        "“Last data received” on the Overview is when new values last arrived, after a drive or a full sync. “Last full sync” in Settings › BMW CarData is the last snapshot from BMW. Each BMW connection holds one car."
      ),
      p(
        "Sync now asks for a full snapshot. BMW allows 50 requests a day, counted again from midnight UTC. When they are used up, the sync waits and MBoard says until when; live updates arrive by themselves."
      ),
      p(
        "When BMW doesn't answer, MBoard tries again by itself. Only when Settings › BMW CarData says to sign in again, use Start personal authorization there. Your old connection keeps working until the new sign-in is complete. If the list of cars doesn't load after it, choose Load vehicles from BMW."
      )
    ]
  },
  {
    id: "sign-in-and-two-factor",
    title: "Sign-in and two-factor",
    blocks: [
      p(
        "Turn on two-factor sign-in in Settings › Account with an authenticator app. Keep the ten backup codes somewhere safe: each works once instead of a code, and New backup codes replaces them."
      ),
      p(
        "“Remember this device for 30 days” skips the code on that device. Changing your password or turning two-factor off forgets remembered devices."
      ),
      p(
        "Lost your phone: sign in with a backup code, then turn two-factor off and on again with the new phone. Without a backup code, the administrator can reset two-factor."
      ),
      p(
        "No verification email after signing up: sign in with your password and choose Send the verification email again."
      ),
      p(
        "Administrators: Settings › Administration › Users withdraws a person's access and gives it back. Their records stay."
      )
    ]
  },
  {
    id: "email-reminders",
    title: "Email reminders",
    blocks: [
      p(
        "At 08:00 MBoard emails you what is coming up or due, in one email for all your cars. On days with nothing to say, no email is sent."
      ),
      list(
        "Maintenance: once when a schedule is within 1,000 km or 30 days, and once when it is due. Logging the work starts over.",
        "Issues and tasks: 7 days before the deadline and on the day.",
        "BMW connection, once you have connected BMW: when BMW needs you to sign in again or a sign-in isn't finished, and once more after 3 days."
      ),
      p(
        "Turn each type on or off in Settings › Account. What you missed while a type was off isn't sent later. Send me a preview shows today's email, up to three times a day."
      )
    ]
  }
];

/** Words in a guide, for the length check (about 120 at most). */
export function helpGuideWordCount(guide: HelpGuide): number {
  return guide.blocks
    .flatMap((block) => (block.kind === "paragraph" ? [block.text] : block.items))
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
}

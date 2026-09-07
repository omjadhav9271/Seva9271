/* Safety Guidelines.
 *
 * Written for the person taking the risk, first. A gig platform that sends people to strangers'
 * addresses and publishes safety advice aimed only at buyers has answered the easy half of the
 * question. The runner section comes first here on purpose, and it leads with the right to refuse.
 */

import { LegalPage, Section, Callout, Bullets, LEGAL_CONTACT } from '@/components/legal-page';

export default function SafetyPage() {
  return (
    <LegalPage
      title="Staying safe on Seva"
      standfirst="What we do, what we do not do, and what each of you can do. Read the half that is about you, then read the other half — knowing what the other person has been told is most of how this works."
    >
      <Callout>
        What we actually check: every runner&apos;s government photo ID against a live selfie taken
        as they apply, reviewed by a person. What we do not do:{' '}
        <strong className="text-white">we do not run police or criminal background checks</strong>,
        and we will never imply that we have. Verified on Seva means we know who someone is, not
        that we vouch for them.
      </Callout>

      <Section n="1" title="If you are running errands">
        <p className="font-semibold text-white">You can always say no.</p>
        <p>
          You can decline any errand, and hand back one you have taken, for any reason or none. It
          costs you the job. It does not cost you your standing, and nobody at Seva will ask you to
          justify it.
        </p>
        <Bullets items={[
          'Read the whole description before taking it. Once you set off there is no renegotiating the job — if it does not add up, do not take it.',
          'Check who posted it. The feed shows how many errands they have completed and their rating from other runners. “New customer” is not a reason to refuse — it is a reason to be a little more careful.',
          'Do not go inside. Almost every errand ends at a door, a gate or a lobby. If someone asks you to come in, you do not have to, and you should not need to.',
          'Call rather than guess. The shop is shut, the price is different, the gate is locked — you have their number for exactly this. Turning back after a call is fine; turning back silently is what starts disputes.',
          'Never spend more than the errand said without agreeing it first, and never lend a customer money.',
          'Photograph the handover. It is the only thing that speaks for you if the errand is later questioned.',
          'Trust your read of a situation over the fee. No errand on this platform is worth a bad feeling in a stairwell.',
        ]} />
        <p className="pt-1">
          Your number is shared with one customer, for one errand, and stops being shared once it is
          settled. If someone contacts you outside an errand, tell us.
        </p>
      </Section>

      <Section n="2" title="If you are posting errands">
        <Bullets items={[
          'Write the errand as if to someone who cannot ask you a question — because until they accept, they cannot.',
          'Look at the tier. It tells you how much of other people’s money that runner has been trusted with before. For anything large, tick “I’ll pay the shop myself” — then nobody is carrying your cash at all.',
          'Meet at the door. You do not need to invite a runner in, and a runner should not expect to be invited.',
          'Do not ask for anything on the prohibited list — controlled substances, alcohol, tobacco, prescriptions without a prescription, or carrying cash and valuables. A runner who refuses these is doing the right thing.',
          'Pay promptly once it is done. Slow payment is the single most common complaint runners make, and it follows you: they rate you on it.',
          'Treat them as someone doing a job, because they are.',
        ]} />
      </Section>

      <Section n="3" title="What we do behind the scenes">
        <Bullets items={[
          'A person reviews every runner’s government ID against a live selfie taken through their camera as they apply — an uploaded photo is not accepted.',
          'Your street address goes to one runner, only after they take your errand, and closes again if it is cancelled. Runners browsing the feed see a pincode and a distance.',
          'Your exact coordinates are never readable by anyone, including runners.',
          'How much of a customer’s money a runner can be asked to handle is capped by a tier they have to earn.',
          'Phone numbers are shared for one errand and stop being shared at settlement.',
          'Every dispute is read by a person, and fault attaches to the account permanently.',
        ]} />
      </Section>

      <Section n="4" title="If something goes wrong">
        <p className="font-semibold text-white">
          If anyone is in immediate danger, call 112 first. Tell us afterwards.
        </p>
        <Bullets items={[
          <>For anything that went wrong on an errand — not done, not delivered, not reimbursed, not paid, or how you were treated — open a case from the errand itself. Say what happened plainly; a person reads it.</>,
          <>Attach proof where you have it. On an errand, the photo the runner took at completion is usually the only record, which is why we ask for one every time.</>,
          <>For anything urgent, or anything that does not fit a case, write to <a href={`mailto:${LEGAL_CONTACT}`} className="text-[#FF9933]">{LEGAL_CONTACT}</a>.</>,
        ]} />
        <p>
          Be clear about what we can do: we can decide what happened and act on the account at
          fault. Because you paid each other directly, we cannot reverse the payment. That is the
          honest limit of an errand, and it is why the tier caps and the ID checks exist.
        </p>
      </Section>
    </LegalPage>
  );
}

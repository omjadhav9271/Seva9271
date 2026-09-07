/* Terms of Service.
 *
 * The load-bearing clause is §4: on a Saathi errand Seva is not a party to the payment, holds
 * nothing, and therefore cannot refund. That is a real consequence of the lead engagement model,
 * and burying it would be the single most dishonest thing this page could do — so it is stated in
 * the callout at the top, again in §4, and again in §8 where disputes are described.
 */

import { LegalPage, Section, Callout, Bullets, LEGAL_ENTITY, LEGAL_CONTACT } from '@/components/legal-page';

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of Service"
      standfirst={`The agreement between you and ${LEGAL_ENTITY} when you use Seva — as a customer posting errands, or as a runner taking them.`}
    >
      <Callout>
        The one thing to understand before anything else: on a Saathi errand you pay your runner
        <strong className="text-white"> directly</strong>. Seva never holds that money, is not a
        party to the payment, and <strong className="text-white">cannot reverse it</strong>. What we
        can do is verify who people are, cap how much of your money a new runner can be asked to
        handle, and decide who was at fault when it goes wrong — with consequences that follow that
        account. What we cannot do is give you a refund from money we never had.
      </Callout>

      <Section n="1" title="What Seva is">
        <p>
          Seva is a marketplace. We introduce people who need something done to independent people
          who will do it, and we keep the record of how that went.
        </p>
        <p>
          <strong className="text-white">Runners are not our employees, agents or contractors.</strong>{' '}
          They choose which errands to take, can negotiate the fee, and work when they like. We
          verify their identity, we do not supervise their work.
        </p>
      </Section>

      <Section n="2" title="Who can use it">
        <p>
          You must be 18 or over and able to enter a contract under Indian law. One account per
          person, with real details. Runners must complete identity verification before taking any
          errand.
        </p>
      </Section>

      <Section n="3" title="Errands — how the agreement works">
        <p>
          When you post an errand you are making an offer: a description of the job and a fee. A
          runner may accept it, or counter with a different fee which you may accept. Once accepted,
          the agreement to do that job is <strong className="text-white">between you and the runner</strong>.
          Seva is not a party to it.
        </p>
        <Bullets items={[
          'Describe the job fully. Your runner reads it before deciding and cannot renegotiate mid-errand.',
          'Either of you may cancel before it is done. A runner who hands an errand back returns it to other runners and cannot take it again; a customer who cancels ends it.',
          'Deadlines you set are what runners see and sort by. An errand expires if nobody takes it.',
        ]} />
      </Section>

      <Section n="4" title="Money">
        <Bullets items={[
          <><strong className="text-white">You pay the runner directly, by UPI.</strong> What they spent for you, plus the agreed fee. Seva does not hold, route, escrow or process this payment.</>,
          <><strong className="text-white">Confirming settlement is your statement that you paid.</strong> Nobody else can mark it for you.</>,
          <><strong className="text-white">If you chose to pay the shop yourself</strong>, only the fee is owed to the runner — the goods are between you and the merchant.</>,
          <><strong className="text-white">Seva charges the runner a fee</strong>, currently 5%, calculated on the errand fee only and never on money they spent for you. It is charged when an errand settles, accrues to their account, and is collected periodically by request. It is not deducted from what you pay.</>,
          <><strong className="text-white">Reimbursement is at cost.</strong> A runner must show what was actually spent and must not add a margin to it.</>,
        ]} />
      </Section>

      <Section n="5" title="What a runner may be asked to handle">
        <p>
          How much of a customer&apos;s money a runner can be trusted with is capped by a tier they
          earn through completed errands and a trust score. A new runner is capped low deliberately.
          Errands where nothing is bought, and errands where the customer pays the merchant
          directly, are not capped — because the runner holds nothing.
        </p>
        <p>
          The thresholds are published on our <a href="/trust" className="text-[#FF9933]">How trust works</a> page.
          The weightings behind the score are not, and will not be.
        </p>
      </Section>

      <Section n="6" title="What you must not ask for, or do">
        <Bullets items={[
          'Anything unlawful, or anything that would require a licence the runner does not hold.',
          'Alcohol, tobacco, or any restricted or controlled substance.',
          'Prescription medicines without a valid prescription in the patient’s name.',
          'Carrying cash, gold, jewellery or bearer instruments.',
          'Anything dangerous, or anything you have not honestly described.',
          'Asking a runner to work outside the errand, or to hand over their contact details for use afterwards.',
          'Harassment, discrimination or abuse of anyone, in any direction.',
          'Creating accounts to inflate ratings, or attempting to buy, trade or farm reviews.',
        ]} />
        <p>
          A runner may refuse or hand back any errand, at any time, for any reason — including a
          reason they do not wish to give.
        </p>
      </Section>

      <Section n="7" title="Reputation">
        <p>
          Reviews come only from someone you actually dealt with, after the errand is settled.
          Neither side sees the other&apos;s until both have written, or fourteen days pass. One
          review per errand per direction. Scores are computed from evidence on a schedule — nobody
          at Seva can hand-set one.
        </p>
        <p>
          Your reputation belongs to you and follows you across everything you do here. It is also a
          record, and we do not delete it on request.
        </p>
      </Section>

      <Section n="8" title="When something goes wrong">
        <p>
          Either side can open a case from the errand, up to fourteen days after settlement. A
          person reads it and decides what happened: who was at fault, or that nobody was.
        </p>
        <Callout>
          <strong className="text-white">A decision is not a refund.</strong> On an errand we hold no
          money and cannot return any. What a decision does is attach fault to an account, which
          moves that person&apos;s reputation and can lead to their removal. If you need the
          protection of money held in trust, that arrives with our booking flow — it is not how
          errands work.
        </Callout>
      </Section>

      <Section n="9" title="Suspension and removal">
        <p>
          We may suspend or remove an account for breaking these terms, for fraud, for repeated
          disputes decided against it, or where we believe someone is a risk to others. Where we
          reasonably can, we will say why.
        </p>
      </Section>

      <Section n="10" title="Our liability">
        <p>
          Seva provides the platform. We are responsible for running it honestly and for the things
          we say we do: verifying identity, applying the tier limits, keeping the record, and
          deciding disputes fairly.
        </p>
        <p>
          We are not responsible for the performance of an errand itself, for goods bought during
          one, or for a payment made directly between two people. To the extent the law allows, our
          total liability to you for any claim is limited to the Seva fees relating to the errand it
          concerns. Nothing here limits liability that cannot lawfully be limited.
        </p>
      </Section>

      <Section n="11" title="Changes, and the law that applies">
        <p>
          We will tell you in the app before a material change takes effect. These terms are
          governed by the laws of India, and the courts at Bengaluru have jurisdiction.
        </p>
        <p>
          Questions: <a href={`mailto:${LEGAL_CONTACT}`} className="text-[#FF9933]">{LEGAL_CONTACT}</a>.
        </p>
      </Section>
    </LegalPage>
  );
}

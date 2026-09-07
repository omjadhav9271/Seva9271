/* Privacy Policy.
 *
 * Written from the CODE, not from a template. Every claim below is checkable against a migration:
 * the reveal windows are errand_location() and errand_contact(), the coordinate lockdown is the
 * column grant on `errands`, the weights-stay-private rule is the absent SELECT grant on
 * errand_review_dimensions.weight. If any of those change, this page is wrong and has to move with
 * them — that is the cost of describing what actually happens rather than what is convenient.
 */

import { LegalPage, Section, Callout, Bullets, LEGAL_ENTITY, LEGAL_CONTACT } from '@/components/legal-page';

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      standfirst={`What ${LEGAL_ENTITY} collects, why, who gets to see it, and what you can make us do about it. Written to be read once and understood, not to be survived.`}
    >
      <Callout>
        The short version: we collect what an errand actually needs and reveal it as narrowly as we
        can. Your address goes to one runner, only after they take your errand. Your phone number
        goes to that same runner and stops being shared when the errand is settled. Your exact
        coordinates never leave our servers at all — not to runners, not to anyone.
      </Callout>

      <Section n="1" title="Who we are">
        <p>
          {LEGAL_ENTITY} operates the Seva marketplace, based in Bengaluru, Karnataka, India. We are
          the data fiduciary for the personal data described here under the Digital Personal Data
          Protection Act, 2023. You can reach us, including with a grievance, at{' '}
          <a href={`mailto:${LEGAL_CONTACT}`} className="text-[#FF9933]">{LEGAL_CONTACT}</a>.
        </p>
      </Section>

      <Section n="2" title="What we collect">
        <p className="font-semibold text-white">From everyone</p>
        <Bullets items={[
          'Your name, email address and password. The password is stored only as a hash by our authentication provider — we cannot read it.',
          'Your mobile number, when you first post an errand or apply to run them. It is how the other side reaches you mid-errand.',
          'What you post: the errand title, your description of it, the fee, the estimated cost of anything to be bought, and the address or pincode.',
          'Your device location, only in the moment you tap “Use my location”. It is a single reading, not a trail — we never follow your position afterwards.',
          'Ratings and written reviews you leave, and the ones left about you.',
          'Basic technical records our hosting provider keeps to run and secure the service.',
        ]} />

        <p className="font-semibold text-white pt-2">Additionally from runners</p>
        <Bullets items={[
          'A government photo ID (Aadhaar, Voter ID or driving licence) and, optionally, a second one.',
          'A live selfie taken through your camera as you apply. We do not accept an uploaded photo for this, because the point is that it was taken then and there.',
          'Your UPI ID, because your customers pay you directly and we need somewhere to send them.',
          'Where you work from — a single point you set once, so we can show you errands near you.',
          'Work history you choose to add, including anything you verify through EPFO.',
        ]} />

        <p className="font-semibold text-white pt-2">What we do not collect</p>
        <Bullets items={[
          'We do not track your location in the background, ever. There is no live tracking on Seva.',
          'We do not read your contacts, photos, messages or other apps.',
          'For errands, we never see or store your payment — you pay the runner directly and we are not in that path.',
        ]} />
      </Section>

      <Section n="3" title="Why we collect it">
        <Bullets items={[
          <><strong className="text-white">To let an errand happen at all</strong> — matching you to runners nearby, giving the one who takes it your address, and giving you both a number to call.</>,
          <><strong className="text-white">To check people are who they say they are</strong> — a human compares your ID against your details before you can take errands.</>,
          <><strong className="text-white">To work out reputation</strong> — from reviews and from what actually happened: jobs finished, jobs dropped, proof attached, disputes that went against someone.</>,
          <><strong className="text-white">To decide disputes</strong> — when one of you says something went wrong, a person on our team reads the record.</>,
          <><strong className="text-white">To collect our fee</strong> — we charge runners a small fee on their errand fee, and need the record of what is owed.</>,
        ]} />
        <p>
          We do not sell your data, we do not share it with advertisers, and we do not use it to
          build profiles for anyone other than you and the person you are dealing with.
        </p>
      </Section>

      <Section n="4" title="Who can see what — the specifics">
        <p>
          This is the part most policies leave vague, so here it is exactly.
        </p>
        <Bullets items={[
          <><strong className="text-white">Your street address:</strong> visible to the single runner who has taken your errand, and only from the moment they take it. Runners browsing the feed see a pincode and a distance, never an address. If the errand is cancelled or expires, it closes again.</>,
          <><strong className="text-white">Your exact coordinates:</strong> visible to nobody. They are used on our servers to measure distance and are not readable by any account, including runners and including you.</>,
          <><strong className="text-white">Your phone number:</strong> shared with the other party for one errand, from acceptance until it is settled. Not before, not after, and never with anyone else.</>,
          <><strong className="text-white">A runner’s UPI ID:</strong> shown to the customer of a live errand so they can pay, and to our admins on the screen where fees are collected.</>,
          <><strong className="text-white">Your ID documents and selfie:</strong> seen by the small team who review applications, and by an admin handling a dispute you are part of. They are never shown to customers or other runners.</>,
          <><strong className="text-white">Your reviews and score:</strong> a runner’s rating and tier are public. A customer’s own reputation score is private to them — a runner deciding whether to take your errand sees how many you have completed and, once at least three people have rated you, your average. Never the underlying number.</>,
        ]} />
      </Section>

      <Section n="5" title="Who else processes it">
        <Bullets items={[
          <><strong className="text-white">Supabase</strong> — our database, authentication and file storage. Your account, your errands and your documents live there.</>,
          <><strong className="text-white">Vercel</strong> — serves the website.</>,
          <><strong className="text-white">Razorpay</strong> — processes card and netbanking payments for the booking flow. It is not involved in Saathi errands at all, because those are paid directly between you and your runner.</>,
          <><strong className="text-white">DigiLocker and EPFO</strong> — only if you choose to verify a document or work history through them.</>,
        ]} />
        <p>
          We may also disclose data where the law requires it, or where it is genuinely necessary to
          investigate fraud or a threat to someone&apos;s safety.
        </p>
      </Section>

      <Section n="6" title="How long we keep it">
        <Bullets items={[
          'Your account and its history stay while your account exists.',
          'Errand records, reviews and dispute decisions are kept after that, because a reputation that vanishes when someone deletes an account is not a reputation. They are detached from your identifying details.',
          'ID documents are kept while you are an active runner and for a period afterwards to answer disputes and legal obligations, then deleted.',
          'Addresses and phone numbers stop being shared with anyone the moment the errand they belonged to is settled.',
        ]} />
      </Section>

      <Section n="7" title="What you can make us do">
        <p>Under the DPDP Act you can ask us to:</p>
        <Bullets items={[
          'Tell you what we hold about you, and who we have shared it with.',
          'Correct anything that is wrong or out of date.',
          'Delete your data, subject to what we must keep for legal reasons and to the dispute and reputation records described above.',
          'Nominate someone to exercise these rights if you die or become incapacitated.',
          'Withdraw consent you have given — though for most of what is listed here, withdrawing it means we can no longer run errands for you.',
        ]} />
        <p>
          Write to <a href={`mailto:${LEGAL_CONTACT}`} className="text-[#FF9933]">{LEGAL_CONTACT}</a>.
          If you are not satisfied with how we answer, you may complain to the Data Protection Board
          of India.
        </p>
      </Section>

      <Section n="8" title="Children">
        <p>
          Seva is not for anyone under 18. We do not knowingly collect data from children, and we
          will delete an account if we learn it belongs to one.
        </p>
      </Section>

      <Section n="9" title="Changes">
        <p>
          If we change this policy in a way that affects you, we will tell you in the app before it
          takes effect. The date at the top always says when it last moved.
        </p>
      </Section>
    </LegalPage>
  );
}

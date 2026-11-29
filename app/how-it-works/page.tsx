import JoinLink from '@/components/join-link';
import {
  Search, Star, CheckCircle, Shield, Clock, Wallet, MapPin,
  MessageCircle, Bell, Award, TrendingUp, ArrowRight
} from 'lucide-react';

/* 🔴 THIS PAGE DESCRIBED A PRODUCT THAT IS NOT LIVE. It walked through browsing 25 categories,
   scheduling a booking, paying into escrow, recurring weekly plans and delivery gigs — none of
   which a customer can do today. Saathi is the only live service (`service_categories.is_live`)
   and it is a LEAD-model category: no escrow, no schedule, no recurring plan. The one public
   explainer contradicting the one live product is worse than having no explainer, so it now
   describes Saathi, and says plainly that the escrow flow arrives with the next service. */
const customerSteps = [
  { icon: Search, title: 'Say what you need', desc: 'Collect a parcel, queue at an office, pay a bill, drop something across town. Add when you need it by and roughly what it will cost.', color: '#FF9933' },
  { icon: Bell, title: 'Runners nearby hear about it', desc: 'We tell verified runners closest to you first, then widen until someone takes it. You are told how many were told.', color: '#138808' },
  { icon: MessageCircle, title: 'One of them takes it', desc: 'Only then do they get your address, and the two of you get each other\u2019s numbers so they can call if something changes.', color: '#054187' },
  { icon: Wallet, title: 'You pay them directly', desc: 'By UPI, straight to the runner \u2014 what they spent for you, plus their fee. Seva never holds this money, so there is no escrow on an errand.', color: '#FF9933' },
];

const providerSteps = [
  { icon: Award, title: 'Apply and verify', desc: 'A short application, a government photo ID and a live selfie. A person reviews it, usually within 24\u201348 hours. You also add the UPI ID your customers will pay you at.', color: '#FF9933' },
  { icon: Bell, title: 'Errands find you', desc: 'When someone nearby posts one, you are told. You see the fee, the distance and the area \u2014 never their address until you take it.', color: '#138808' },
  { icon: Clock, title: 'Do it, and show it', desc: 'Take it, call them if anything changes, then mark it done with a photo \u2014 the bill if you bought something, otherwise whatever shows it was done.', color: '#054187' },
  { icon: TrendingUp, title: 'Get paid, and climb', desc: 'They pay you directly. Seva charges a small fee on your errand fee only, never on what you spent for them, and collects it separately. Finished errands raise your tier and the amount you can be trusted with.', color: '#FF9933' },
];

const faqs = [
  { q: 'What can I actually book right now?', a: 'One thing: Saathi, our errand service \u2014 someone nearby who will collect, queue, pay, drop or fetch for you. Everything else you may have heard about is not open yet. We open one trade at a time, and only when it works end to end.' },
  { q: 'How are runners verified?', a: 'Every runner submits a government photo ID and a live selfie taken through their camera as they apply \u2014 an uploaded photo is not accepted. A person on our team checks it before approving them. We do not run police background checks, and we never claim a runner has one.' },
  { q: 'Are runners employed by Seva?', a: 'No. They are independent people who choose which errands to take and can counter your fee before taking one. Seva verifies who they are, decides disputes, and keeps the reputation record \u2014 it does not employ or supervise them.' },
  { q: 'How does the money work on an errand?', a: 'You pay the runner directly by UPI: what they spent for you, plus the fee you agreed. Seva never holds it and never routes it, so there is no escrow on an errand and nothing for us to refund. We charge the runner a small fee on their errand fee only \u2014 never on your shopping \u2014 after the errand is done.' },
  { q: 'Then what protects me?', a: 'Three things. Runners are ID-verified before they can take anything. How much of your money a runner can be asked to handle is capped by a tier they have to earn \u2014 a new runner cannot be sent to spend \u20b95,000. And if it goes wrong you can open a case: a person reads it and decides what happened, which follows that account permanently. What we cannot do is reverse a payment we were never part of.' },
  { q: 'Can I keep my money out of a stranger\u2019s hands entirely?', a: 'Yes \u2014 tick \u201cI\u2019ll pay the shop myself\u201d when you post. You pay the merchant directly while the runner is at the counter, they never hold your money, and because there is nothing to trust them with, any verified runner can take the job.' },
  { q: 'What if the shop is shut, or the price is different?', a: 'They call you. Once a runner takes your errand you each get the other\u2019s number, for that errand only, and it stops being shared once it is settled. There is no chat thread \u2014 an errand moves too fast for one.' },
  { q: 'What about escrow, cards, wallets and recurring bookings?', a: 'Those belong to the booking flow, which arrives with the next service we open. On a booking your money will sit in escrow until you confirm the work. None of it applies to an errand, and none of it is live today.' },
];

export default function HowItWorksPage() {
  return (
    <div className="min-h-screen bg-[#0d0d0d] pt-20">
      {/* Hero */}
      <section className="py-20 bg-[#0a0a0a] text-center">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <h1 className="text-4xl sm:text-5xl font-black text-white mb-4">
            How <span className="text-[#138808]">Seva</span> Works
          </h1>
          <p className="text-gray-400 text-lg mb-8">
            Seva is open for one service today: Saathi, our errand runners. Here is exactly how
            it works, including where your money goes.
          </p>
          <div className="flex flex-wrap gap-4 justify-center">
            <JoinLink href="/services/saathi" className="saffron-btn rounded-xl px-6 py-3 font-semibold text-sm">
              Post an errand
            </JoinLink>
            <JoinLink href="/become-provider" className="border border-[#138808]/50 text-[#138808] hover:bg-[#138808]/10 rounded-xl px-6 py-3 font-semibold text-sm transition-all">
              Run errands
            </JoinLink>
          </div>
        </div>
      </section>

      {/* For Customers */}
      <section className="py-20 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center mb-12">
          <span className="text-[#FF9933] font-semibold text-sm uppercase tracking-wider">For Customers</span>
          <h2 className="text-3xl font-black text-white mt-2">Get an errand done in 4 steps</h2>
        </div>

        <div className="grid md:grid-cols-4 gap-6 relative">
          <div className="hidden md:block absolute top-10 left-[calc(12.5%+24px)] right-[calc(12.5%+24px)] h-px bg-gradient-to-r from-[#FF9933]/30 via-[#138808]/30 to-[#FF9933]/30" />
          {customerSteps.map((step, i) => (
            <div key={step.title} className="text-center">
              <div
                className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-5 shadow-lg"
                style={{ background: `${step.color}20`, boxShadow: `0 8px 24px ${step.color}20` }}
              >
                <step.icon className="w-8 h-8" style={{ color: step.color }} />
              </div>
              <div className="w-8 h-8 rounded-full bg-[#FF9933] text-white text-sm font-black flex items-center justify-center mx-auto mb-3 -mt-2">
                {i + 1}
              </div>
              <h3 className="font-bold text-white mb-2">{step.title}</h3>
              <p className="text-sm text-gray-400 leading-relaxed">{step.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* For Providers */}
      <section className="py-20 bg-[#0a0a0a]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-12">
            <span className="text-[#138808] font-semibold text-sm uppercase tracking-wider">For Runners</span>
            <h2 className="text-3xl font-black text-white mt-2">Start Earning in 4 Steps</h2>
          </div>

          <div className="grid md:grid-cols-4 gap-6">
            {providerSteps.map((step, i) => (
              <div key={step.title} className="bg-[#161616] border border-[#2a2a2a] rounded-2xl p-6 text-center seva-card-hover">
                <div className="w-12 h-12 rounded-xl flex items-center justify-center mx-auto mb-4" style={{ background: `${step.color}15` }}>
                  <step.icon className="w-6 h-6" style={{ color: step.color }} />
                </div>
                <div className="w-7 h-7 rounded-full bg-[#138808] text-white text-xs font-black flex items-center justify-center mx-auto mb-3">
                  {i + 1}
                </div>
                <h3 className="font-bold text-white mb-2">{step.title}</h3>
                <p className="text-sm text-gray-400 leading-relaxed">{step.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Key Features */}
      <section className="py-20 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <h2 className="text-3xl font-black text-white text-center mb-12">Platform Features</h2>
        <div className="grid md:grid-cols-3 gap-6">
          {[
            { icon: Shield, title: 'ID Verified', desc: 'Every provider\'s government photo ID is checked by our team before approval.', color: '#FF9933' },
            { icon: Star, title: 'Reviews you cannot buy', desc: 'Only someone you actually dealt with can rate you, after the money is confirmed \u2014 and neither side sees the other\u2019s until both have written.', color: '#138808' },
            { icon: MapPin, title: 'Nearest runners first', desc: 'Your errand goes to verified runners close to you first, then further out until someone takes it.', color: '#054187' },
            { icon: Wallet, title: 'Money stays yours', desc: 'You pay your runner directly by UPI. Seva never holds it \u2014 and caps how much of it a runner can be asked to handle.', color: '#FF9933' },
            { icon: MessageCircle, title: 'A number, not a chatbox', desc: 'You and your runner get each other\u2019s number when they take the errand, and only until it is settled.', color: '#138808' },
            { icon: Bell, title: 'Told, not guessed at', desc: 'You see how many runners were told about your errand, and hear the moment one takes it.', color: '#054187' },
          ].map((f) => (
            <div key={f.title} className="bg-[#161616] border border-[#2a2a2a] rounded-2xl p-5 flex gap-4 seva-card-hover">
              <div className="w-12 h-12 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: `${f.color}15` }}>
                <f.icon className="w-6 h-6" style={{ color: f.color }} />
              </div>
              <div>
                <h3 className="font-bold text-white mb-1">{f.title}</h3>
                <p className="text-sm text-gray-400 leading-relaxed">{f.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* FAQ */}
      <section className="py-20 bg-[#0a0a0a]">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <h2 className="text-3xl font-black text-white text-center mb-12">Frequently Asked Questions</h2>
          <div className="space-y-4">
            {faqs.map((faq, i) => (
              <details
                key={i}
                className="group bg-[#161616] border border-[#2a2a2a] rounded-2xl overflow-hidden"
              >
                <summary className="flex items-center justify-between cursor-pointer px-6 py-5 text-white font-semibold hover:text-[#FF9933] transition-colors list-none">
                  {faq.q}
                  <ArrowRight className="w-4 h-4 text-gray-500 group-open:rotate-90 transition-transform flex-shrink-0" />
                </summary>
                <div className="px-6 pb-5 text-sm text-gray-400 leading-relaxed border-t border-[#222] pt-4">
                  {faq.a}
                </div>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="py-20 max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 text-center">
        <h2 className="text-3xl font-black text-white mb-4">Need something done?</h2>
        <p className="text-gray-400 mb-8">Post it in a minute. An ID-verified runner near you picks it up, and you pay them directly by UPI.</p>
        <div className="flex flex-wrap gap-4 justify-center">
          <JoinLink href="/services/saathi?new=1" className="saffron-btn rounded-xl px-8 py-4 font-semibold">
            Post an errand
          </JoinLink>
          <JoinLink href="/become-provider" className="border border-[#FF9933]/40 text-[#FF9933] hover:bg-[#FF9933]/10 rounded-xl px-8 py-4 font-semibold transition-all">
            Become a runner
          </JoinLink>
        </div>
      </section>
    </div>
  );
}

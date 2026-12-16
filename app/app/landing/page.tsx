'use client';

import { useState, useEffect } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import NewsletterForm from '@/components/NewsletterForm';
import { getEditions } from '@/lib/db';
import { formatUsd } from '@/lib/utils';

interface FAQItemProps {
  question: string;
  answer: string;
}

function FAQItem({ question, answer }: FAQItemProps) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="border-b border-white/10">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="w-full py-6 flex items-center justify-between text-left group"
      >
        <span className="text-lg md:text-xl font-medium group-hover:text-white/80 transition-colors">{question}</span>
        <span className={`text-2xl transition-transform duration-300 ${isOpen ? 'rotate-45' : ''}`}>+</span>
      </button>
      <div className={`overflow-hidden transition-all duration-500 ease-in-out ${isOpen ? 'max-h-[500px] pb-8' : 'max-h-0'}`}>
        <p className="text-[#666] leading-relaxed max-w-2xl text-sm md:text-base">
          {answer}
        </p>
      </div>
    </div>
  );
}

export default function LandingPage() {
  const [editions, setEditions] = useState<any[]>([]);
  const [selectedEdition, setSelectedEdition] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function loadEditions() {
      try {
        const data = await getEditions();
        if (data && data.length > 0) {
          setEditions(data);
          setSelectedEdition(data[0]);
        }
      } catch (err) {
        console.error('Error loading editions from Supabase:', err);
      } finally {
        setLoading(false);
      }
    }
    loadEditions();
  }, []);

  return (
    <div className="min-h-screen flex flex-col bg-black text-white selection:bg-white selection:text-black">
      <main className="flex-1">
        {/* HERO SECTION — Compact so Live Drops peek immediately on laptops */}
        <section className="section-container pt-8 pb-8 md:pt-12 md:pb-10 text-center relative overflow-hidden">
          {/* Ambient Glow */}
          <div className="absolute top-0 left-1/2 -translate-x-1/2 w-full h-full bg-[radial-gradient(circle_at_center,_rgba(255,255,255,0.03)_0%,_transparent_70%)] pointer-events-none" />

          <div className="animate-fade-in flex flex-col items-center relative z-10">
            <span className="text-[0.6rem] font-bold uppercase tracking-[0.26em] text-[#888] mb-3 px-3.5 py-1 border border-white/10 rounded-full">
              Made to order
            </span>
            <h1 className="text-3xl sm:text-5xl lg:text-6xl font-bold tracking-tight leading-[1.02] mb-5 sm:mb-6 max-w-4xl">
              Scale fashion without trapped capital
            </h1>

            <div className="flex flex-wrap gap-3 justify-center items-center">
              <a href="#collections-slider" className="btn-circuit">
                <span>Shop Limited Drops</span>
              </a>
              <a href="#how-it-works" className="btn-outline-circuit border-white/15 hover:border-white/35">
                How It Works
              </a>
            </div>
          </div>
        </section>

        {/* COLLECTIONS SLIDER SECTION */}
        <section id="collections-slider" className="py-8 sm:py-12 border-t border-white/[0.05] relative overflow-hidden bg-white/[0.01]">
          <div className="section-container relative z-10">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-5 sm:mb-7">
              <div>
                <span className="text-[0.6rem] font-bold uppercase tracking-[0.25em] text-[#888] mb-1 block">
                  Fashion made for you
                </span>
                <h2 className="text-2xl sm:text-3xl lg:text-4xl font-bold tracking-tight">
                  Select Your Edition.
                </h2>
              </div>
              <p className="text-[#888] text-xs sm:text-sm max-w-sm">
                Reserve pieces directly from the atelier before the window closes.
              </p>
            </div>

            {loading ? (
              <div className="flex flex-col items-center justify-center py-12 gap-3">
                <div className="w-9 h-9 border-2 border-white/10 border-t-white rounded-full animate-spin" />
                <span className="text-xs font-mono text-[#555]">Loading collections...</span>
              </div>
            ) : editions.length > 0 ? (
              <div className="flex flex-col">
                {/* Edition Cards Grid — 2 cols on mobile, 3 on tablet, 4 on desktop */}
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-5">
                  {editions.map((edition) => (
                    <Link
                      key={edition.id}
                      href={`/drop?edition=${edition.id}`}
                      className="group block relative rounded-2xl overflow-hidden transition-all duration-300 cursor-pointer border border-white/10 bg-white/[0.02] hover:border-white/30 hover:bg-white/[0.04] hover:-translate-y-0.5 hover:shadow-[0_10px_30px_rgba(255,255,255,0.05)]"
                    >
                      <div className="aspect-[3/4] relative overflow-hidden bg-[#0D0D0D]">
                        <Image
                          src={edition.images?.[0]?.url || edition.image_url || '/satin.png'}
                          alt={edition.name}
                          fill
                          className="object-cover object-top transition-transform duration-700 group-hover:scale-105"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/25 to-transparent" />

                        <div className="absolute top-2 left-2 right-2 flex items-center justify-between gap-1">
                          <span className="text-[0.55rem] font-bold font-mono tracking-wider text-white/85 uppercase px-2 py-0.5 rounded-full bg-black/65 backdrop-blur-md border border-white/15">
                            {edition.max_supply} Run
                          </span>
                          {!edition.published && (
                            <span className="text-[0.52rem] font-bold font-mono tracking-wider uppercase px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                              Preview
                            </span>
                          )}
                        </div>

                        <div className="absolute bottom-2.5 left-2.5 right-2.5 sm:bottom-3.5 sm:left-3.5 sm:right-3.5">
                          <h3 className="text-xs sm:text-base font-bold text-white mb-1 sm:mb-1.5 group-hover:text-emerald-400 transition-colors line-clamp-2 leading-snug">
                            {edition.name}
                          </h3>

                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs sm:text-sm font-mono font-semibold text-white/95">
                              {edition.has_variable_prices ? 'Variable' : formatUsd(edition.price_usd, { includeCode: false })}
                            </span>
                            <span className="text-[0.65rem] sm:text-xs text-white/70 group-hover:text-white transition-colors shrink-0">
                              View →
                            </span>
                          </div>
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              </div>
            ) : (
              <div className="card-glass max-w-xl mx-auto p-12 text-center flex flex-col items-center gap-4 border-white/10 rounded-3xl">
                <span className="text-[0.6rem] font-bold uppercase tracking-[0.25em] text-amber-400 font-mono">
                  Atelier Curation In Progress
                </span>
                <h3 className="text-2xl font-bold">Inaugural Collection Preparing</h3>
                <p className="text-sm text-[#888] leading-relaxed max-w-md">
                  New on-chain escrow drops are currently being initialized. Visit the drop chamber to preview upcoming atelier pieces.
                </p>
                <Link href="/drop" className="btn-circuit mt-2 py-3 px-8 text-xs">
                  <span>Enter Drop Chamber</span>
                </Link>
              </div>
            )}
          </div>
        </section>

        {/* SECTION TWO — WHY CIRCUIT EXISTS */}
        <section className="bg-white/[0.01] border-y border-white/[0.05] py-10 md:py-14">
          <div className="section-container grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-12 items-center">
            <div className="order-2 lg:order-1 max-w-xl">
              <span className="text-[0.6rem] font-bold uppercase tracking-[0.25em] text-[#666] mb-3 block">
                Why Circuit Exists
              </span>
              <h2 className="text-2xl sm:text-3xl md:text-4xl font-bold tracking-tight mb-4 leading-tight">
                Fashion often produces before real demand exists.
              </h2>
              <div className="space-y-3 text-[#888] leading-relaxed text-sm">
                <p>When those bets fail, the result is excess inventory, markdowns, and capital losses.</p>
                <p className="text-white font-medium">Circuit flips the order.</p>
              </div>
            </div>

            <div className="order-1 lg:order-2">
              <div className="card-glass overflow-hidden relative h-[240px] sm:h-[300px] lg:h-[360px] group border-white/[0.08]">
                <Image src={selectedEdition?.images?.[0]?.url || "/satin.png"} alt="Process shot" fill className="object-cover object-top opacity-70 group-hover:scale-105 transition-transform duration-1000" />
                <div className="absolute inset-0 bg-gradient-to-t from-black/60 to-transparent" />
              </div>
            </div>
          </div>
        </section>

        {/* HOW IT WORKS */}
        <section id="how-it-works" className="py-10 md:py-14 section-container">
          <div className="text-center mb-6 sm:mb-8">
            <h2 className="text-2xl sm:text-3xl md:text-4xl font-bold tracking-tight">How It Works.</h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-px bg-white/10 border border-white/10 rounded-2xl overflow-hidden">
            {[
              {
                step: '01',
                title: 'Payment in Escrow',
                desc: 'Your payment is held until your garment arrives.',
              },
              {
                step: '02',
                title: 'Dynamic Production',
                desc: 'Your garment is made after your order is confirmed.',
              },
              {
                step: '03',
                title: 'Verifiable Digital Tag',
                desc: 'Every garment gets a permanent record when it is made.',
              },
            ].map((item, i) => (
              <div key={i} className="bg-black p-5 sm:p-6 flex flex-col gap-2 group hover:bg-white/[0.02] transition-colors">
                <span className="text-[0.65rem] font-mono font-bold text-white/40 group-hover:text-emerald-400 transition-colors">{item.step}</span>
                <h4 className="text-base font-bold text-white">{item.title}</h4>
                <p className="text-xs text-[#888] leading-relaxed">{item.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* THE GARMENT (Editorial Gallery) */}
        <section className="section-container py-8 md:py-12">
          <div className="flex items-end justify-between mb-5 sm:mb-6">
            <div className="flex flex-col gap-1">
              <span className="text-[0.6rem] font-bold uppercase tracking-[0.25em] text-[#666]">Made to order</span>
              <h2 className="text-xl sm:text-3xl font-bold tracking-tight">A better way to fashion.</h2>
            </div>
            <span className="text-[0.62rem] font-mono text-[#666] uppercase tracking-widest hidden sm:block border border-white/10 px-3.5 py-1.5 rounded-full">
              Made to Measure // Circuit
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:gap-5">
            {/* Image 1 */}
            <div className="relative w-full h-[220px] sm:h-[340px] lg:h-[420px] rounded-2xl overflow-hidden border border-white/[0.08] shadow-[0_15px_40px_rgba(0,0,0,0.45)] group bg-[#0A0A0A]">
              <Image src="/yellow-gown.jpg" alt="Craft Detail Front" fill className="object-cover object-top group-hover:scale-105 transition-transform duration-1000 ease-out" />
            </div>

            {/* Image 2 */}
            <div className="relative w-full h-[220px] sm:h-[340px] lg:h-[420px] rounded-2xl overflow-hidden border border-white/[0.08] shadow-[0_15px_40px_rgba(0,0,0,0.45)] group bg-[#0A0A0A]">
              <Image src="/yellow-gown2.jpg" alt="Craft Detail Angle" fill className="object-cover object-top group-hover:scale-105 transition-transform duration-1000 ease-out" />
            </div>
          </div>
        </section>

        {/* FAQ Section */}
        <section className="section-container py-10 md:py-14" id="faq">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 lg:gap-12">
            <div>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight">FAQ</h2>
              <p className="text-[#666] mt-2 text-xs sm:text-sm leading-relaxed max-w-xs">
                Quick answers on how pre-orders, escrow protection, and digital passports work.
              </p>
            </div>
            <div className="lg:col-span-2">
              <FAQItem
                question="1. What does made-to-order actually mean?"
                answer="Your garment is only produced after you place an order. We do not manufacture inventory in advance and hope it sells later."
              />
              <FAQItem
                question="2. Do I need crypto or a wallet to use Circuit?"
                answer="No. You sign up with your email and complete your order normally."
              />
              <FAQItem
                question="3. What happens to my payment while I wait?"
                answer="Your payment is secured until your order is delivered. Circuit does not receive funds upfront. Payment is only released after delivery is confirmed."
              />
              <FAQItem
                question="4. What is the digital record attached to each garment?"
                answer="Each Circuit garment includes a permanent digital record showing when it was produced, what drop it belongs to, and its ownership history."
              />
              <FAQItem
                question="5. Can I resell my Circuit garment?"
                answer="Yes. Each garment carries a verifiable ownership record, making resale and authenticity easier to track."
              />
              <FAQItem
                question="6. How limited is each drop?"
                answer="Each drop has a fixed maximum quantity. Once that number is reached, orders close."
              />
              <FAQItem
                question="7. How long does production take?"
                answer="Production begins only after your order is confirmed. Timeline is specific to each drop and communicated before you commit."
              />
            </div>
          </div>
        </section>

        {/* FINAL CTA */}
        <section className="section-container pb-32">
          <div className="card-glass p-12 md:p-24 text-center overflow-hidden relative border-white/[0.05]">
            <div className="absolute inset-0 opacity-10 bg-[radial-gradient(circle_at_center,_#fff_0%,_transparent_70%)]" />
            <div className="relative z-10 max-w-2xl mx-auto">
              <h2 className="text-4xl md:text-6xl font-bold mb-8 tracking-tighter text-white">
                Get early access
              </h2>

              <NewsletterForm />
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

import { Icon } from '../Icon';
import { useLayoutEffect, useRef, useState } from 'react';
import { PAID_OFFER_TEXT, PAID_OFFER_URL } from '../../shared/paidOffer';
import './paid-offer.css';

export function PaidOfferBand({onDismiss, url = PAID_OFFER_URL, text = PAID_OFFER_TEXT, className}: {onDismiss(): void; url?: string; text?: string; className?: string}) {
  return <aside className={className ? `paid-offer-band ${className}` : 'paid-offer-band'} role="note">
    <span>{text}{url && <> <a href={url} target="_blank" rel="noopener noreferrer">くわしく見る</a></>}</span>
    <button type="button" className="btn-ghost" aria-label="有料プラグインの案内を閉じる" data-tooltip="閉じる" onClick={onDismiss}><Icon name="x" /></button>
  </aside>;
}

export function usePaidOfferResult(claimPaidOffer?: () => boolean) {
  const [offerJobId, setOfferJobId] = useState<string | null>(null);
  const claim = useRef(claimPaidOffer);
  useLayoutEffect(() => { claim.current = claimPaidOffer; });
  const showPaidOfferFor = (job: {id: string; phase: string; error?: string}) => {
    if (job.phase === 'complete' && !job.error && claim.current?.()) setOfferJobId(job.id);
  };
  return {offerJobId, showPaidOfferFor, dismissPaidOffer: () => setOfferJobId(null)};
}

import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import Icon from '../Icon';

/** The way on from one of the three pages to the next: a card that is one link, with what is there. */
export default function NextPageLink({ to, state, title, hint }) {
  return (
    <Link to={to} state={state} className="card wp-next">
      <span>
        <strong>{title}</strong>
        <span>{hint}</span>
      </span>
      <Icon icon={ChevronRight} />
    </Link>
  );
}

import { useFeedPin } from "../hooks/usePosts";
import { useAuth } from "../store/auth";
import Icon from "./Icon";

export default function FeedPinButton({ postId }: { postId: string }) {
  const { user } = useAuth();
  return user?.role === "admin" ? <FeedPinControl postId={postId} /> : null;
}

function FeedPinControl({ postId }: { postId: string }) {
  const pin = useFeedPin(postId);
  return <div className="feed-pin-control">
    <button className="btn btn-ghost feed-pin-control__button" type="button" aria-label={pin.label}
      title={pin.label} disabled={pin.disabled} onClick={pin.toggle}>
      <Icon name="pin" size={18} filled={pin.pinned} />
    </button>
    {pin.error && <small className="error" role="alert">{pin.error}</small>}
  </div>;
}

package brain.ai;

/** A completed provider turn without tool calls or public content. */
public final class EmptyChatReplyException extends RuntimeException {
    EmptyChatReplyException() { super("empty_chat_reply"); }
}

import { Fragment, type ReactNode } from "react";
import { Lexer, type Token, type Tokens } from "marked";

// The lexer only returns tokens. The renderer owns every element and never
// copies an agent-supplied URL, HTML fragment, or attribute into the DOM.
function render(tokens: Token[]): ReactNode {
  return tokens.map((token, index) => <Fragment key={index}>{renderToken(token)}</Fragment>);
}

function renderToken(token: Token): ReactNode {
  switch (token.type) {
    case "paragraph": return <p>{render((token as Tokens.Paragraph).tokens)}</p>;
    case "strong": return <strong>{render((token as Tokens.Strong).tokens)}</strong>;
    case "em": return <em>{render((token as Tokens.Em).tokens)}</em>;
    case "codespan": return <code>{(token as Tokens.Codespan).text}</code>;
    case "code": return <pre className="overflow-auto"><code>{(token as Tokens.Code).text}</code></pre>;
    case "br": return <br />;
    case "list": {
      const { ordered, items } = token as Tokens.List;
      const children = items.map((item, index) => <li key={index}>{render(item.tokens)}</li>);
      return ordered
        ? <ol className="list-decimal space-y-1 pl-6">{children}</ol>
        : <ul className="list-disc space-y-1 pl-6">{children}</ul>;
    }
    case "text": {
      const text = token as Tokens.Text;
      return text.tokens ? render(text.tokens) : text.text;
    }
    case "escape": return (token as Tokens.Escape).text;
    case "link": return render((token as Tokens.Link).tokens);
    case "image": return (token as Tokens.Image).text;
    case "space": return null;
    default: return token.raw;
  }
}

export function AgentText({ text }: { text: string }) {
  return (
    <div className="space-y-2 whitespace-pre-line break-words leading-relaxed [&_code]:rounded [&_code]:bg-muted [&_code]:px-1">
      {render(Lexer.lex(text, { gfm: false, breaks: false }))}
    </div>
  );
}

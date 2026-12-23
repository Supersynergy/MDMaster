import styled from 'styled-components'

export const Container = styled.div`
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  user-select: none;
  overflow: auto;
  font-size: 0.8rem;
  .explorer-tree { flex: 1; min-height: 100px; }
  .explorer-actions, .explorer-history, .explorer-notice {
    padding: 5px 8px;
    border-bottom: 1px solid ${(p) => p.theme.borderColor};
    flex-shrink: 0;
    font-size: 0.75rem;
    button, summary {
      display: block;
      width: 100%;
      padding: 5px;
      background: transparent;
      color: inherit;
      border: 0;
      border-radius: ${(p) => p.theme.smallBorderRadius};
      text-align: left;
      font: inherit;
      cursor: pointer;
      overflow-wrap: anywhere;
      &:hover { background: ${(p) => p.theme.hoverColor}; color: ${(p) => p.theme.primaryFontColor}; }
      &:focus-visible { outline: 2px solid ${(p) => p.theme.accentColor}; }
    }
    summary { display: list-item; }
    i { margin-right: 6px; }
    small { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  }
  .explorer-actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(115px, 1fr)); }
  .explorer-history { overflow-y: auto; max-height: 33%; }
  .explorer-history.no-folder { max-height: none; flex: 1; }
  .no-folder + .explorer-tree { display: none; }
  .explorer-notice button { text-decoration: underline; }
  p { padding: 6px; font-size: 0.75rem; }
`

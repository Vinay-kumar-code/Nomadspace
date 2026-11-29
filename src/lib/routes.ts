type SharedRoute = { kind: 'post' | 'place' | 'profile' | 'journey'; id: string };

const paths = { story: 'post', place: 'place', people: 'profile', journey: 'journey' } as const;

export function routeFromLocation(pathname = window.location.pathname, hash = window.location.hash): SharedRoute | undefined {
  const match = /^\/(story|place|people|journey)\/([A-Za-z0-9_-]{1,80})\/?$/.exec(pathname);
  if (match) return { kind: paths[match[1] as keyof typeof paths], id: match[2] };
  const params = new URLSearchParams(hash.slice(1));
  for (const kind of ['post', 'place', 'profile', 'journey'] as const) {
    const id = params.get(kind);
    if (id && /^[A-Za-z0-9_-]{1,80}$/.test(id)) return { kind, id };
  }
}

export function clearSharedLocation() {
  if (routeFromLocation()) window.history.replaceState(window.history.state, '', '/' + window.location.search);
}

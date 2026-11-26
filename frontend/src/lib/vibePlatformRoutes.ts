const platformIdPattern = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
const audiencePath = new RegExp(`^/vibe/${platformIdPattern}(?:\\?manage=1)?$`, 'i')
const adminPath = new RegExp(`^/teacher/vibe-platform/${platformIdPattern}$`, 'i')

export function platformReturnPath(search: string, student = false) {
  const next = new URLSearchParams(search).get('next')
  if (!next) return undefined
  if (audiencePath.test(next)) return student ? next.split('?')[0] : next
  return !student && adminPath.test(next) ? next : undefined
}

export function platformAdminLogin(path: string) {
  return adminPath.test(path) ? `/login?next=${encodeURIComponent(path)}` : '/login'
}

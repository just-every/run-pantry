export async function uploadFile(file: File) {
  if (!file.name.toLowerCase().endsWith('.xlsx')) return { name: file.name, content: await file.text() }
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return { name: file.name, base64: btoa(binary) }
}

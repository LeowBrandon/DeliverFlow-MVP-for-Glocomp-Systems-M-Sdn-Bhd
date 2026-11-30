import assert from 'node:assert/strict';
export const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/HsAAAAASUVORK5CYII=','base64');
export async function uploadPodPhoto(root,secret) {
 const response=await fetch(`${root}/api/pod/${secret}/photos`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:png});
 assert.equal(response.status,201,'Synthetic POD photo upload failed');
 return response.json();
}

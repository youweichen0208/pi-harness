/** FileReader includes MIME parameters such as audio/webm;codecs=opus.
 * Base64 itself never contains a comma, even when the codec list does. */
export function readUploadBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const value = String(reader.result);
			resolve(value.slice(value.lastIndexOf(",") + 1));
		};
		reader.onerror = reader.onabort = () => reject(reader.error ?? new Error("File read failed"));
		reader.readAsDataURL(file);
	});
}

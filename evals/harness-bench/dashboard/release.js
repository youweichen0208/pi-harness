(() => {
	const filters = [...document.querySelectorAll("#filters select")];
	const rows = [...document.querySelectorAll("#cases tbody tr")];
	const count = document.querySelector("#filters output");
	const update = () => {
		let n = 0;
		for (const row of rows) {
			row.hidden = !filters.every(input => !input.value || input.value === row.dataset[input.dataset.field]);
			if (!row.hidden) n++;
		}
		count.textContent = n + " / " + rows.length + " 个阶段";
	};
	for (const f of filters) f.addEventListener("change",update);
	document.querySelector("#filters button").addEventListener("click",() => {
		for (const f of filters) f.value = "";
		update();
	});
	update();
})();

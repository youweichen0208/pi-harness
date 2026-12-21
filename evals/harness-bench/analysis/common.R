suppressPackageStartupMessages({
	library(lmerTest)
	library(jsonlite)
})

read_input <- function() {
	text <- paste(readLines(file("stdin"), warn = FALSE), collapse = "\n")
	fromJSON(text)
}

inputs <- read_input()
make_data <- function(d) {
	d$project <- factor(d$task)
	d$category <- factor(substr(d$task, 1, 1))
	d$model <- factor(d$model)
	d$full <- as.numeric(d$arm == "H111") - 0.5
	d$Plan <- as.numeric(substr(d$arm, 2, 2) == "1") - 0.5
	d$Subagent <- as.numeric(substr(d$arm, 3, 3) == "1") - 0.5
	d$Background <- as.numeric(substr(d$arm, 4, 4) == "1") - 0.5
	d$rerun <- as.numeric(d$rerun)
	d
}
formula_for <- function(data, component, sensitivity, outcome = "score") {
	terms <- if (component) "Plan * Subagent * Background" else "full"
	fixed <- c("category", "model", if (sensitivity) c("position", "rerun"))
	vary <- vapply(fixed, function(n) length(unique(data[[n]])) > 1, TRUE)
	rhs <- c(terms, fixed[vary], "(1 | project)", "(1 | project:model)")
	as.formula(paste(outcome, "~", paste(rhs, collapse = " + ")))
}
converged <- function(fit) {
	msg <- fit@optinfo$conv$lme4$messages
	!any(!grepl("singular", msg, ignore.case = TRUE)) && fit@optinfo$conv$opt == 0
}
evaluate <- function(data, component, sensitivity, confidence) {
	f <- formula_for(data, component, sensitivity)
	ddf <- "Kenward-Roger"
	fit <- tryCatch(lmer(f, data = data, REML = TRUE), error = function(e) NULL)
	if (is.null(fit) || !converged(fit)) {
		ddf <- "Satterthwaite"
		fit <- lmer(f, data = data, REML = TRUE, control = lmerControl(optimizer = "bobyqa", optCtrl = list(maxfun = 150000)))
	}
	if (!converged(fit)) stop("Mixed model failed to converge with the fallback optimizer")
	tab <- tryCatch(coef(summary(fit, ddf = ddf)), error = function(e) NULL)
	if (is.null(tab) || !"df" %in% colnames(tab) || any(!is.finite(tab[, "df"]))) {
		ddf <- "Satterthwaite"
		tab <- coef(summary(fit, ddf = ddf))
	}
	terms <- if (component) c("Plan", "Subagent", "Background", "Plan:Subagent", "Plan:Background",
		"Subagent:Background", "Plan:Subagent:Background") else "full"
	result <- list()
	for (term in terms) {
		if (!term %in% rownames(tab)) next
		x <- tab[term, ]
		ci <- qt((1+confidence)/2, x[["df"]]) * x[["Std. Error"]]
		result[[term]] <- list(estimate=x[["Estimate"]], se=x[["Std. Error"]], df=x[["df"]],
			p=x[["Pr(>|t|)"]], lower=x[["Estimate"]]-ci, upper=x[["Estimate"]]+ci,
			method=ddf, singular=isSingular(fit), n=nrow(data), confidence=confidence)
	}
	list(terms=result, variance=as.data.frame(VarCorr(fit))[,c("grp","vcov")],
		fixed=names(fixef(fit)), residualSigma=sigma(fit))
}

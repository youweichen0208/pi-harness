source("/code/common.R")
set.seed(inputs$seed)
trials <- inputs$iterations
pilot <- make_data(inputs$pilot)
fitted <- evaluate(pilot, FALSE, FALSE, 0.95)
sd_component <- function(group) {
	sqrt(sum(fitted$variance$vcov[fitted$variance$grp == group]))
}
sigma <- fitted$residualSigma
if (!is.finite(sigma) || sigma < .Machine$double.eps) stop("Pilot residual variance is not estimable")
paired <- aggregate(score ~ task + model + arm, data=pilot, FUN=mean)
wide <- reshape(paired, idvar=c("task","model"), timevar="arm", direction="wide")
wide$delta <- wide$score.H111-wide$score.N
project_delta <- aggregate(delta ~ task, data=wide, FUN=mean)
# Retain the observed variation of project contrasts. Do not subtract
# measurement error from six pilot projects. Component slopes cannot be
# estimated from N and H111, so give them at least half a residual SD.
pair_slope <- sd(project_delta$delta)
component_slope <- max(pair_slope, sigma/2)
levels <- seq(0,1,.01)

make_design <- function(n,component) {
	projects <- paste0(rep(c("A","B","C"),each=n/3), rep(seq_len(n/3),3))
	arms <- if (component) sprintf("H%d%d%d",rep(0:1,each=4),rep(0:1,each=2),rep(0:1,4)) else c("N","H111")
	d <- expand.grid(task=projects, model=unique(as.character(pilot$model)), arm=arms, r=seq_len(if (component) 3 else 5),
		KEEP.OUT.ATTRS=FALSE,stringsAsFactors=FALSE)
	d$rerun <- FALSE
	d$position <- 1
	make_data(d)
}
extract <- function(result,terms) {
	do.call(rbind,lapply(terms,function(key) {
		t <- result$terms[[key]]
		if (is.null(t) || !all(is.finite(c(t$estimate,t$se,t$df))) || t$se <= 0) stop("Missing contrast")
		c(t$estimate,t$se,t$df)
	}))
}
# One non-zero treatment at a time. The four nuisance p-values include
# H5=1, since the pilot cannot identify its joint distribution with H2-H4.
# For Holm the target must pass the next step after other rejections.
holm_cut <- function(p,i) {
	k <- 0
	for (x in sort(c(p[-i],1))) {
		if (x > 0.05/(5-k)) break
		k <- k+1
	}
	0.05/(5-k)
}
one_design <- function(n) {
	pair <- make_design(n,FALSE)
	factors <- make_design(n,TRUE)
	row_ids <- function(d) paste(d$task,d$model,d$arm,d$r)
	mutual <- match(row_ids(factors),row_ids(pair))
	common <- which(!is.na(mutual))
	simulate <- function() {
		p <- rnorm(n,0,sd_component("project"))
		pm <- rnorm(n*3,0,sd_component("project:model"))
		random_intercept <- function(d) {
			0.5+p[as.integer(d$project)]+pm[as.integer(interaction(d$project,d$model))]
		}
		e <- rnorm(nrow(pair),0,sigma)
		z <- rnorm(nrow(factors),0,sigma)
		z[common] <- e[mutual[common]]
		pair$score <- random_intercept(pair)+rnorm(n,0,pair_slope)[pair$project]*pair$full+e
		factors$score <- random_intercept(factors)+z
		for (key in c("Plan","Subagent","Background")) {
			factors$score <- factors$score+rnorm(n,0,component_slope)[factors$project]*factors[[key]]
		}
		ab <- evaluate(pair,FALSE,FALSE,.95)
		fac <- evaluate(factors,TRUE,FALSE,.95)
		est <- rbind(extract(ab,"full"),extract(fac,c("Plan","Subagent","Background")))
		pvals <- 2*pt(-abs(est[,1]/est[,2]),est[,3])
		cuts <- vapply(1:4,function(i) holm_cut(pvals,i),0.0)
		list(est=est,crit=qt(1-cuts/2,est[,3]),methods=c(ab$terms$full$method,fac$terms$Plan$method),
			singular=c(ab$terms$full$singular,fac$terms$Plan$singular))
	}
	counts <- array(0,dim=c(3,4,length(levels)))
	methods <- list("Kenward-Roger"=0,"Satterthwaite"=0)
	failures <- singular <- 0
	scales <- c(1,1.5,2)
	for (i in seq_len(trials)) {
		s <- tryCatch(suppressMessages(suppressWarnings(simulate())),error=function(e) NULL)
		if (is.null(s)) { failures <- failures+1; next }
		for (method in s$methods) methods[[method]] <- methods[[method]]+1
		singular <- singular + sum(s$singular)
		# For linear REML, a fixed-effect shift changes only the chosen
		# coefficient. Multiplying the component response by a constant
		# scales estimates and SE equally, leaving the KR/Satterthwaite df
		# unchanged. Reuse that same fit over the entire MDE grid.
		for (j in 1:3) for (h in 1:4) {
			scale <- if (h==1) 1 else scales[j]
			reject <- abs(s$est[h,1]+levels/scale)>s$crit[h]*s$est[h,2]
			counts[j,h,] <- counts[j,h,]+reject
		}
	}
	scenarios <- lapply(1:3,function(j) {
		hypotheses <- list()
		for (h in 1:4) {
			curve <- counts[j,h,]/trials
			power <- curve[11]
			mde <- levels[which(curve>=.8)[1]]
			hypotheses[[paste0("H",h)]] <- list(curve=curve,atTen=power,mde=mde,
				mcse=sqrt(power*(1-power)/trials),reachesTarget=power>=.8)
		}
		list(scale=scales[j],hypotheses=hypotheses)
	})
	list(projects=n,paired=nrow(pair),factorial=nrow(factors),completed=trials-failures,failures=failures,
		singular=singular,methods=methods,scenarios=scenarios)
}
designs <- lapply(c(9,18),one_design)
meets <- function(d) all(vapply(d$scenarios,function(s) all(vapply(s$hypotheses,function(h) h$reachesTarget,TRUE)),TRUE))
result <- list(iterations=trials,seed=inputs$seed,grid=levels,pilot=list(n=nrow(pilot),residualSigma=sigma,
	projectSigma=sd_component("project"),projectModelSigma=sd_component("project:model"),
	pairSlope=pair_slope,componentSlope=component_slope),designs=designs,wave1Meets=meets(designs[[1]]),
	bothWavesMeet=meets(designs[[2]]),additionalRuns=1134,adjustment="Holm, 5 tests, one effect shifted, H5 p=1")
cat(toJSON(result,auto_unbox=TRUE,digits=15,na="null",null="null"))
